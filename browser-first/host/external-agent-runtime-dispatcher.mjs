// Intent citation: docs/architecture/ADR-056-provider-fabric-boundary-external-agent-runtimes.md#4-wire-format
// Intent citation: docs/architecture/ADR-055-resonant-extension-framework.md
//
// External Agent Runtime Dispatcher
//
// The bridge-side dispatcher for external-agent-runtime addons
// (ADR-056 §4). Given:
//   - an addon manifest (loaded from `examples/addons/*.json` or
//     `public/addons/*.json`),
//   - a per-caller grant store (shape below; the bridge supplies this,
//     typically from `bridge-grants-store.mjs`),
//   - an audit ledger (shape below; the bridge supplies this,
//     typically from `bridge-audit-ledger.mjs`),
//   - a tool name declared in the manifest,
//   - a payload (model + messages + explicit safe options),
// this module:
//   1. Looks up the addon by id (with a strict id validator).
//   2. Validates the caller holds the per-caller grant for every
//      capability the tool requires (`requiredCapabilities`),
//      honoring grant expiry.
//   3. Resolves the manifest's `service.entrypoint` and asserts the
//      URL points at a loopback address before posting to
//      `${entrypoint}/api/v1/chat/completions` (the DeepSeek
//      OpenAI-compatible interface).
//   4. Records the dispatch + outcome in the audit ledger, with the
//      request body recursively redacted of credentials before it
//      ever leaves this module.
//   5. Returns the result to the bridge caller.
//
// This module is a LIBRARY. It does not register a route itself; the
// bridge consumes it via `addon-delegation-host-service.mjs` (or any
// future route owner). Test file:
//   browser-first/test/external-agent-runtime-dispatcher.test.mjs

import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import undici from "undici";

const moduleDir = dirname(fileURLToPath(import.meta.url));
// browser-first/host/external-agent-runtime-dispatcher.mjs -> repo root is
// two levels up (`browser-first/host` -> `browser-first` -> repo root).
// Manifests are looked up first in `examples/addons/` then
// `public/addons/`.
export const DEFAULT_REPO_ROOT = resolvePath(moduleDir, "..", "..");

// Strict addon id pattern: dot-separated lowercase segments, each 1-64
// characters of `[a-z0-9-]`, leading char of each segment is alphanumeric.
// Examples: `addon.deepseek-harness`, `addon.recursive-mas`.
const ADDON_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}(?:\.[a-z0-9][a-z0-9-]{0,63})*$/;

// Hosts the dispatcher will POST to. Only loopback: prevents a malicious
// manifest from turning the dispatcher into an arbitrary SSRF proxy.
// IPv6 appears with brackets when parsed by WHATWG URL (the host portion
// of `http://[::1]:3080` is the literal string "[::1]"); we accept both
// spellings so callers can use either.
export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/**
 * Outbound transport: loopback socket pin (defense-in-depth).
 *
 * The hostname allowlist (`LOOPBACK_HOSTS`) plus the DNS resolution check
 * (`assertHostnameLoopback`) are the primary SSRF boundary. This connector
 * is a second, socket-level layer that closes the DNS-rebinding TOCTOU gap:
 *
 *   1. The target hostname is resolved ONCE (and cached) by
 *      `resolveLoopbackOnce`, and the resolved address is verified to be a
 *      loopback literal before connecting. `net.connect`/`tls.connect` are
 *      given that exact IP literal, so there is no second resolver step that
 *      could return a different (non-loopback) address.
 *   2. The outbound socket's source address is bound to the loopback
 *      interface (`127.0.0.1` or `::1`) so the kernel cannot pick an
 *      external interface even if the destination were somehow rewritten.
 *
 * IP-literal entrypoints (`127.0.0.1`, `::1`) skip the resolver entirely.
 * The only name the allowlist admits is `localhost`, which resolves through
 * the local hosts table; the connector re-verifies loopback regardless.
 */
const loopbackResolutionCache = new Map();

function resolveLoopbackOnce(hostname, callback) {
  const bare = String(hostname ?? "").replace(/^\[|\]$/g, "");
  const familyOfLiteral = net.isIP(bare);
  if (familyOfLiteral !== 0) {
    return callback(null, bare, familyOfLiteral);
  }
  const cached = loopbackResolutionCache.get(bare);
  if (cached) {
    return callback(null, cached.address, cached.family);
  }
  dnsLookup(bare, { all: true }).then((addresses) => {
    const firstLoopback = addresses.find((entry) => isLoopbackAddress(entry.address));
    if (!firstLoopback) {
      return callback(new Error(`host ${bare} does not resolve to a loopback address`));
    }
    const family = net.isIP(firstLoopback.address);
    loopbackResolutionCache.set(bare, { address: firstLoopback.address, family });
    callback(null, firstLoopback.address, family);
  }, callback);
}

function loopbackConnector(options, callback) {
  const { hostname, protocol, port, servername } = options;
  resolveLoopbackOnce(hostname, (resolveError, address, family) => {
    if (resolveError) {
      return callback(resolveError);
    }
    const localAddress = family === 6 ? "::1" : "127.0.0.1";
    const socketOptions = { host: address, port, family, localAddress };

    if (protocol === "https:") {
      const socket = tls.connect({
        ...socketOptions,
        servername: servername || hostname,
        ALPNProtocols: ["http/1.1"],
      });
      socket.once("secureConnect", () => callback(null, socket));
      socket.once("error", (err) => callback(err));
      return socket;
    }

    const socket = net.connect(socketOptions);
    socket.setNoDelay(true);
    socket.once("connect", () => callback(null, socket));
    socket.once("error", (err) => callback(err));
    return socket;
  });
}

let sharedLoopbackAgent = null;

/**
 * Get (or lazily create) a process-wide undici `Agent` whose connector pins
 * every connection to a verified loopback address and binds the source socket
 * to the loopback interface. Shared so we don't accumulate connection pools.
 */
export function getSharedLoopbackAgent() {
  if (sharedLoopbackAgent === null) {
    sharedLoopbackAgent = new undici.Agent({ connect: loopbackConnector });
  }
  return sharedLoopbackAgent;
}

// Field names treated as credential-shaped at any depth during audit
// redaction. Match is case-insensitive, substring against the lowercased
// key. A matching key's entire value is replaced with `[REDACTED]` (leaf or
// container). A container key that merely *names* a credential (e.g.
// `credentials`) is not in this list, so it is walked into and its inner
// `authorization`/`apiKey` leaves are redacted individually.
const REDACTED_KEY_SUBSTRINGS = ["api-key", "api_key", "apikey", "token", "secret", "password"];

// The only `options` keys the dispatcher will forward to the upstream.
// Any other key in `options` is dropped silently. This closes the hole
// where a caller could use `options.model` / `options.messages` to
// override the explicit `model` / `messages` arguments.
const SAFE_OPTION_KEYS = new Set(["temperature", "top_p", "max_tokens", "stream", "stop"]);

/**
 * Validate an addon id. Returns the validity verdict; rejection carries
 * a `reason` so the dispatcher can map it to a deny reason without
 * throwing.
 */
export function validateAddonId(addonId) {
  if (typeof addonId !== "string" || addonId.length === 0) {
    return { ok: false, reason: "addon-id-empty" };
  }
  if (addonId.length > 64) {
    return { ok: false, reason: "addon-id-too-long" };
  }
  if (!ADDON_ID_PATTERN.test(addonId)) {
    return { ok: false, reason: "addon-id-malformed" };
  }
  return { ok: true };
}

/**
 * Find an addon manifest by id. Searches `examples/addons/*.json` then
 * `public/addons/*.json`. Returns `{ ok: true, manifest, path }` or
 * `{ ok: false, reason, detail }` so the caller can deny without ever
 * letting a traversal character reach the filesystem.
 */
export async function findAddonManifest(addonId, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const idCheck = validateAddonId(addonId);
  if (!idCheck.ok) {
    return {
      ok: false,
      reason: "addon-id-invalid",
      detail: `addonId ${JSON.stringify(addonId)} rejected: ${idCheck.reason}`,
    };
  }
  const candidates = [
    resolvePath(repoRoot, "examples", "addons"),
    resolvePath(repoRoot, "public", "addons"),
  ];
  for (const dir of candidates) {
    const path = resolvePath(dir, `${addonId}.json`);
    try {
      const raw = await readFile(path, "utf8");
      return { ok: true, manifest: JSON.parse(raw), path };
    } catch (err) {
      if (err && err.code === "ENOENT") continue;
      throw err;
    }
  }
  return {
    ok: false,
    reason: "addon-not-found",
    detail: `addon manifest ${addonId}.json not found`,
  };
}

/**
 * Look up a tool by name on a manifest. Returns the tool descriptor or
 * null. Caller decides what to do with `null`.
 */
export function findTool(manifest, toolName) {
  return (manifest?.tools ?? []).find((t) => t.name === toolName) ?? null;
}

/**
 * Decide whether the caller's per-caller grants cover every capability
 * the tool requires AND every covering grant is still in force (not
 * expired). Pure: returns `{ ok, missing }` where `missing` is the list
 * of uncovered capabilities.
 *
 * `perCallerGrants` is a bridge-supplied accessor with the shape:
 *   { get(callerId): { capabilities: Map<string, true>, expiresAt?: Map<string, number | null> } | undefined }
 * The dispatcher never invents expiry data; if `expiresAt` is absent,
 * every covering grant is treated as non-expiring (the bridge is the
 * source of truth for grant TTL).
 */
export function checkToolGrants({
  tool,
  perCallerGrants,
  callerId,
  now = () => Date.now(),
  approval,
  verifyApproval,
} = {}) {
  const required = tool?.requiredCapabilities ?? [];
  // Fail closed when the tool does not declare its required capabilities.
  // The original `if (required.length === 0) return ok:true` short-circuit
  // let any caller dispatch a tool that has no policy authority attached.
  // The bridge is the source of truth for capability grants; a manifest
  // that omits `requiredCapabilities` cannot be safely invoked.
  if (!Array.isArray(required) || required.length === 0) {
    return { ok: false, missing: [], reason: "capability-undetermined" };
  }
  // Enforce human-approval gate when the tool declares
  // `requiresHumanApproval: true`. The caller must present a host-issued
  // approval token, and the host must supply a verifier for it. The
  // dispatcher cannot itself decide whether an opaque token is valid, so it
  // fails closed when the verifier is absent or rejects the token.
  if (tool.requiresHumanApproval === true) {
    if (typeof approval !== "string" || approval.length === 0) {
      return { ok: false, missing: [], reason: "approval-required" };
    }
    if (typeof verifyApproval !== "function") {
      return { ok: false, missing: [], reason: "approval-unverifiable" };
    }
    let verified = false;
    try {
      verified = Boolean(verifyApproval(approval, { callerId, toolName: tool.name }));
    } catch {
      return { ok: false, missing: [], reason: "approval-invalid" };
    }
    if (!verified) {
      return { ok: false, missing: [], reason: "approval-invalid" };
    }
  }
  const missing = [];
  const bucket = perCallerGrants?.get ? perCallerGrants.get(callerId) : undefined;
  const caps = bucket?.capabilities;
  const expiresAt = bucket?.expiresAt;
  for (const capability of required) {
    let granted = false;
    if (caps && typeof caps.get === "function") {
      granted = Boolean(caps.get(capability));
      if (granted && expiresAt && typeof expiresAt.get === "function") {
        const expiry = expiresAt.get(capability);
        if (typeof expiry === "number" && expiry <= now()) {
          granted = false;
        }
      }
    }
    if (!granted) missing.push(capability);
  }
  if (missing.length > 0) return { ok: false, missing, reason: "capability-denied" };
  return { ok: true, missing: [] };
}

/**
 * Wire-protocol: convert a delegation request payload into a Cordis
 * /api/v1/chat/completions POST body. Cordis exposes the DeepSeek
 * OpenAI-compatible interface at `${entrypoint}/api/v1/chat/completions`.
 *
 * Only explicit fields are forwarded: `model`, `messages`, and a safe
 * allowlist of `options`. The caller CANNOT override `model` or
 * `messages` via the `options` argument — those keys are stripped from
 * `options` before it is merged, so a caller passing `{ options: { model:
 * "evil" } }` is ignored.
 */
export function buildChatCompletionsRequest({ model, messages, options } = {}) {
  const safeOptions = {};
  if (options && typeof options === "object" && !Array.isArray(options)) {
    for (const key of SAFE_OPTION_KEYS) {
      if (Object.prototype.hasOwnProperty.call(options, key)) {
        safeOptions[key] = options[key];
      }
    }
  }
  return {
    model: typeof model === "string" && model.length > 0 ? model : "deepseek-chat",
    messages: Array.isArray(messages) ? messages : [],
    ...safeOptions,
  };
}

/**
 * Assert that an entrypoint URL is loopback-only. The dispatcher will
 * never POST to a non-loopback host — that closes the SSRF path where
 * a malicious manifest could point `service.entrypoint` at an external
 * host and have the bridge do the egress on its behalf.
 *
 * Returns `{ ok: true, url }` or `{ ok: false, reason, detail }`.
 */
/**
 * Test whether an IP literal is in a loopback range. IPv4: 127.0.0.0/8
 * (RFC 1123). IPv6: ::1/128 (RFC 4291). Anything else (private RFC 1918,
 * link-local, public) is rejected.
 */
export function isLoopbackAddress(ip) {
  if (typeof ip !== "string") return false;
  if (ip === "127.0.0.1" || ip === "::1") return true;
  if (ip.startsWith("127.")) {
    // 127.0.0.0/8 — any 127.x.y.z is loopback.
    const octets = ip.split(".");
    if (octets.length !== 4) return false;
    return octets.every((o) => /^(0|[0-9]{1,3})$/.test(o) && Number(o) >= 0 && Number(o) <= 255);
  }
  return false;
}

/**
 * Resolve a hostname to its addresses. If every returned address is a
 * loopback literal, the name is safe to use. Otherwise the host is
 * treated as non-loopback.
 */
async function assertHostnameLoopback(hostname) {
  // IP literals (no DNS needed): IPv4 and bracketed/bracketless IPv6.
  const bracketed = hostname.startsWith("[") && hostname.endsWith("]");
  const candidate = bracketed ? hostname.slice(1, -1) : hostname;
  if (isLoopbackAddress(candidate)) return { ok: true };
  // Anything that LOOKS like an IP literal but isn't loopback is rejected
  // without a DNS lookup. Avoids the resolver's tendency to be permissive
  // about malformed inputs.
  const looksLikeIpv4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(candidate);
  const looksLikeIpv6 = candidate.includes(":");
  if (looksLikeIpv4 || looksLikeIpv6) {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: `host ${hostname} is not a loopback address`,
    };
  }
  // Hostname: resolve and verify every returned address is loopback.
  let addresses;
  try {
    const result = await dnsLookup(hostname, { all: true });
    addresses = result.map((r) => r.address);
  } catch (err) {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: `DNS lookup of ${hostname} failed: ${String((err && err.message) || err)}`,
    };
  }
  if (addresses.length === 0) {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: `DNS lookup of ${hostname} returned no addresses`,
    };
  }
  for (const addr of addresses) {
    if (!isLoopbackAddress(addr)) {
      return {
        ok: false,
        reason: "entrypoint-not-allowed",
        detail: `host ${hostname} resolves to ${addr}, which is not a loopback address`,
      };
    }
  }
  return { ok: true };
}

/**
 * Assert that an entrypoint URL is loopback-only. The dispatcher will
 * never POST to a non-loopback host — that closes the SSRF path where
 * a malicious manifest could point `service.entrypoint` at an external
 * host and have the bridge do the egress on its behalf.
 *
 * Returns `{ ok: true, url }` synchronously, OR `{ ok: false, reason,
 * detail }` for static failures. To also enforce loopback DNS for
 * non-IP hostnames (`localhost`, custom names), call the async
 * `assertLoopbackEntrypointResolved` below.
 */
export function assertLoopbackEntrypoint(entrypoint) {
  if (typeof entrypoint !== "string" || entrypoint.length === 0) {
    return {
      ok: false,
      reason: "entrypoint-invalid",
      detail: "service.entrypoint is not a non-empty string",
    };
  }
  let url;
  try {
    url = new URL(entrypoint);
  } catch {
    return {
      ok: false,
      reason: "entrypoint-invalid",
      detail: `service.entrypoint is not a valid URL: ${entrypoint}`,
    };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: `protocol ${url.protocol} is not allowed (http/https only)`,
    };
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: `host ${url.hostname} is not loopback; only 127.0.0.1, ::1, [::1], localhost are allowed`,
    };
  }
  if (url.port === "0") {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: "port 0 is not allowed (would resolve to a kernel-chosen port)",
    };
  }
  // Reject userinfo (`http://u:p@host`) — the raw entrypoint could otherwise
  // smuggle credentials into the URL handed to fetch, and the audit ledger
  // would record them in the `entrypoint` field.
  if (url.username !== "" || url.password !== "") {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail: "userinfo (user:password@host) is not allowed in service.entrypoint",
    };
  }
  // Reject query and fragment: the dispatcher appends `/api/v1/chat/completions`
  // to the URL, and an entrypoint like `http://host?x=y` would otherwise put
  // the path in the query string.
  if (url.search !== "" || url.hash !== "") {
    return {
      ok: false,
      reason: "entrypoint-not-allowed",
      detail:
        "query string and fragment are not allowed in service.entrypoint (dispatcher appends a fixed path)",
    };
  }
  return { ok: true, url };
}

/**
 * Async loopback assertion. Same as `assertLoopbackEntrypoint` plus a
 * DNS-resolution check: if the hostname is a name (not an IP literal),
 * every resolved address MUST be in 127.0.0.0/8 or ::1/128. This closes
 * the gap where `/etc/hosts` or a malicious DNS resolver could redirect
 * `localhost` to an external IP.
 *
 * `expectedPort`: when provided, the URL's port MUST equal this value
 * (the host-trusted port). Any other port — even a loopback one —
 * is rejected: the bridge, the OpenCode server, the Hermes dashboard
 * and any other local service must not be reachable through a
 * different addon's entrypoint.
 */
export async function assertLoopbackEntrypointResolved(entrypoint, { expectedPort } = {}) {
  const staticCheck = assertLoopbackEntrypoint(entrypoint);
  if (!staticCheck.ok) return staticCheck;
  const { url } = staticCheck;
  // Strip IPv6 brackets if present (hostname has them for the URL; we
  // want the bare literal for the IP classifier).
  const hostname =
    url.hostname.startsWith("[") && url.hostname.endsWith("]")
      ? url.hostname.slice(1, -1)
      : url.hostname;
  const dnsCheck = await assertHostnameLoopback(hostname);
  if (!dnsCheck.ok) return dnsCheck;
  if (expectedPort !== undefined && expectedPort !== null) {
    const effectivePort = url.port || (url.protocol === "https:" ? "443" : "80");
    if (effectivePort !== String(expectedPort)) {
      return {
        ok: false,
        reason: "port-mismatch",
        detail: `entrypoint port ${effectivePort || "(default)"} does not match the host-trusted port ${expectedPort}`,
      };
    }
  }
  return { ok: true, url };
}

/**
 * Recursive redact of credential-shaped values from an object. Walks
 * plain objects and arrays, returning a deep clone with every matching
 * credential key's VALUE replaced by `[REDACTED]` — whether that value is
 * a leaf or a nested container. A container key that merely *names* a
 * credential (e.g. `credentials`) is recursed into so the inner
 * `authorization`/`apiKey` leaves are redacted rather than collapsing the
 * whole object.
 */
export function redactRequestForLog(value, depth = 0) {
  if (depth > 8) return "[REDACTED:depth-limit]";
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((v) => redactRequestForLog(v, depth + 1));
  }
  if (typeof value === "object") {
    // Walk into plain objects AND null-prototype objects (e.g.
    // `Object.create(null)`). The previous check returned any non-Object-
    // prototype value untouched, which left null-prototype credential
    // carriers unredacted.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out = proto === null ? Object.create(null) : {};
    for (const key of Object.keys(value)) {
      const lower = key.toLowerCase();
      const child = value[key];
      const isAuth = lower === "authorization";
      // A credential-shaped key is sensitive regardless of whether its value
      // is a leaf or a container. Redact the ENTIRE subtree so containers like
      // `apiKey: ["..."]` or `password: { value: "..." }` cannot leak their
      // contents into the audit record.
      const isCredentialKey = REDACTED_KEY_SUBSTRINGS.some((needle) => lower.includes(needle));
      if (isAuth || isCredentialKey) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactRequestForLog(child, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Drain an SSE response body. Parses each `event:` / `data:` block as a
 * single SSE event. The stream is fully consumed on every path; if the
 * caller stops reading, the underlying reader is cancelled so the
 * socket is released and the upstream connection is closed.
 *
 * `textDecoder` is exposed for tests; production callers leave it unset.
 */
export async function consumeSseStream(
  response,
  { maxBytes = 8 * 1024 * 1024, textDecoder = new TextDecoder("utf-8") } = {},
) {
  if (!response || !response.body) {
    return { events: [], raw: "", truncated: false, closed: true };
  }
  const reader = response.body.getReader();
  const events = [];
  let raw = "";
  let buffer = "";
  let truncated = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = textDecoder.decode(value, { stream: true });
      raw += chunk;
      if (raw.length > maxBytes) {
        truncated = true;
        break;
      }
      // Normalize line endings to LF so CRLF-delimited streams (which the
      // SSE spec permits) split on the same blank-line boundary as LF-only
      // streams. Per-chunk replacement is safe across chunk boundaries: a
      // CRLF split across two chunks becomes `\n` + `\n` == `\n\n`.
      buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        // A single block can contain multiple lines (event:, data:, id:, retry:).
        let eventName;
        const dataLines = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          // ignore other fields (id:, retry:, comments starting with `:`)
        }
        if (eventName !== undefined || dataLines.length > 0) {
          events.push({ event: eventName, data: dataLines.join("\n"), raw: block });
        }
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    // Always cancel the reader so the upstream socket is closed. Even on
    // a normal end-of-stream we issue cancel() to release the connection
    // back to the pool — fetch() does not release a streaming body until
    // the reader is explicitly closed or the response is fully drained.
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }
  return { events, raw, truncated, closed: true };
}

function normalizeDeclaredPort(port) {
  if (port === undefined || port === null || port === "") return null;
  const num = typeof port === "number" ? port : Number(String(port).trim());
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return String(num);
}

export async function postToCordis({
  entrypoint,
  request,
  signal,
  fetchImpl,
  declaredPort,
  consumeSse = consumeSseStream,
}) {
  // Host-trusted port is required BEFORE any egress. A loopback hostname is
  // not enough: the bridge, the OpenCode server, the Hermes dashboard and any
  // other local service all share the loopback interface, so the dispatcher
  // must be pinned to the exact port the host authorized for this addon. The
  // port must never be derived from the entrypoint URL under test.
  const trustedPort = normalizeDeclaredPort(declaredPort);

  // Loopback assertion (static + DNS) runs FIRST so a non-loopback host is
  // reported as `entrypoint-not-allowed` rather than `port-undetermined`.
  const loopback = await assertLoopbackEntrypointResolved(entrypoint, {
    expectedPort: trustedPort,
  });
  if (!loopback.ok) {
    return { ok: false, status: 0, body: null, reason: loopback.reason, detail: loopback.detail };
  }
  if (trustedPort === null) {
    return {
      ok: false,
      status: 0,
      body: null,
      reason: "port-undetermined",
      detail: "no host-trusted port was supplied; refusing to dispatch to a loopback service",
    };
  }

  // Build the URL from `origin` (scheme + host + port). The previous
  // implementation appended the path to `href`, which put the path into
  // the query string for entrypoints like `http://host?x=y`.
  const url = `${loopback.url.origin}/api/v1/chat/completions`;
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: request?.stream === true ? "text/event-stream" : "application/json",
    },
    body: JSON.stringify(request),
    // A loopback service answering 3xx must not be allowed to redirect
    // the POST to another host. The dispatcher's contract is loopback-only;
    // a redirect is by definition an attempt to leave that boundary.
    redirect: "error",
  };
  if (signal) init.signal = signal;

  // Custom `fetchImpl` (tests) is used as-is; otherwise use the
  // loopback-pinned undici Agent (see `getSharedLoopbackAgent`) so the
  // outbound connection is resolved once to a loopback address and its source
  // socket is bound to the loopback interface.
  const activeFetch =
    fetchImpl ??
    ((url, init) => undici.fetch(url, { ...init, dispatcher: getSharedLoopbackAgent() }));

  let response;
  try {
    response = await activeFetch(url, init);
  } catch (error) {
    return { ok: false, status: 0, body: null, error: String(error) };
  }
  const isSse =
    request?.stream === true ||
    (typeof response.headers?.get === "function" &&
      (response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream"));
  if (isSse) {
    // Drain the SSE stream fully. `consumeSseStream` cancels the reader
    // in a `finally` block so the socket is closed on every path — normal
    // end, truncation, or upstream error. We never call `response.json()`
    // on a streaming response.
    try {
      const sse = await consumeSse(response);
      return {
        ok: response.ok,
        status: response.status,
        body: null,
        stream: true,
        events: sse.events,
        sseRaw: sse.raw,
        sseTruncated: sse.truncated,
        sseClosed: sse.closed,
      };
    } catch (error) {
      // Even on parse failure, the stream was drained (see consumeSseStream's
      // finally block). Return a deny-shaped result so the bridge can record
      // the upstream as errored.
      return {
        ok: false,
        status: response.status,
        body: null,
        stream: true,
        events: [],
        sseClosed: true,
        error: String(error),
      };
    }
  }
  // Non-streaming: JSON response, body read once.
  let body = null;
  let jsonError = null;
  try {
    body = await response.json();
  } catch (error) {
    jsonError = String(error);
    body = null;
  }
  // A 2xx with a body that is not valid JSON must not be reported as success
  // (fail closed). A non-2xx is already `ok: false` regardless of body shape.
  if (response.ok && jsonError !== null) {
    return {
      ok: false,
      status: response.status,
      body: null,
      error: `upstream returned a non-JSON body: ${jsonError}`,
    };
  }
  return { ok: response.ok, status: response.status, body };
}

/**
 * The single callable entry point for the bridge. Returns one of:
 *   - `{ outcome: "allow", response: <upstream body> }` for JSON replies
 *   - `{ outcome: "allow", stream: true, events, sseRaw, sseClosed }` for SSE
 *   - `{ outcome: "deny", reason: <deny code>, detail: <string> }`
 *
 * Host-authority contract (both inputs fail closed when absent):
 *   - `declaredPort` (number | string): the host-validated loopback port this
 *     addon is authorized to use. The host derives it from its own reserved-port
 *     allowlist — never from `service.entrypoint`. The dispatcher only checks
 *     that the entrypoint's effective port equals it. Missing/invalid →
 *     `port-undetermined`; mismatch → `port-mismatch`.
 *   - `verifyApproval(approval, { callerId, toolName }) => boolean`: the host's
 *     approval verifier for tools with `requiresHumanApproval: true`. The token
 *     is opaque to the dispatcher; it only calls this verifier and fails closed
 *     (`approval-unverifiable` / `approval-invalid`) when the verifier is
 *     absent, throws, or returns falsy.
 *
 * Caller MUST pass `auditLedger.record(...)`. If omitted, audit is silently
 * skipped — but in production callers always wire it.
 *
 * `repoRoot` (optional) overrides the manifest search root. Useful for tests.
 */
export async function dispatchExternalAgentRuntime({
  addonId,
  toolName,
  payload,
  callerId,
  perCallerGrants,
  auditLedger,
  fetchImpl,
  repoRoot,
  approval,
  declaredPort,
  verifyApproval,
  consumeSse,
}) {
  const lookup = await findAddonManifest(addonId, { repoRoot });
  if (!lookup.ok) {
    return { outcome: "deny", reason: lookup.reason, detail: lookup.detail };
  }
  const manifest = lookup.manifest;
  const tool = findTool(manifest, toolName);
  if (!tool) {
    return {
      outcome: "deny",
      reason: "unknown-tool",
      detail: `tool ${toolName} not declared in addon ${addonId}`,
    };
  }
  const grant = checkToolGrants({ tool, perCallerGrants, callerId, approval, verifyApproval });
  if (!grant.ok) {
    const detail =
      grant.reason === "approval-required"
        ? `tool ${toolName} requires human approval; no approval token supplied`
        : grant.reason === "approval-unverifiable"
          ? `tool ${toolName} requires human approval; no host approval verifier was supplied`
          : grant.reason === "approval-invalid"
            ? `tool ${toolName} requires human approval; the supplied token failed host verification`
            : grant.reason === "capability-undetermined"
              ? `tool ${toolName} declares no requiredCapabilities; cannot be dispatched without explicit policy`
              : `caller ${callerId} missing per-caller grants for: ${grant.missing.join(", ")}`;
    return {
      outcome: "deny",
      reason: grant.reason ?? "capability-denied",
      detail,
    };
  }
  const entrypoint = manifest.service?.entrypoint;
  const request = buildChatCompletionsRequest(payload ?? {});
  // `declaredPort` is the host-trusted port, supplied by the bridge. The
  // dispatcher must never derive it from `service.entrypoint` (that would
  // compare the URL against itself and admit any loopback port).
  const response = await postToCordis({ entrypoint, request, fetchImpl, declaredPort, consumeSse });
  // Entrypoint-level denies (loopback assertion, port mismatch/undetermined,
  // DNS check) happen BEFORE any upstream call, so there is nothing to audit.
  if (response.reason && response.status === 0) {
    return { outcome: "deny", reason: response.reason, detail: response.detail };
  }
  const redactedRequest = redactRequestForLog(request);
  const streamTruncated = response.stream === true && response.sseTruncated === true;
  const upstreamOk = response.ok && !streamTruncated;
  if (auditLedger?.record) {
    auditLedger.record({
      callerId,
      addonId,
      tool: toolName,
      entrypoint,
      request: redactedRequest,
      upstreamStatus: response.status,
      upstreamOk,
      stream: response.stream === true,
      sseTruncated: response.sseTruncated === true,
      denyReason: upstreamOk
        ? null
        : response.status === 0
          ? "upstream-unreachable"
          : streamTruncated
            ? "upstream-truncated"
            : "upstream-error",
    });
  }
  if (!upstreamOk) {
    return {
      outcome: "deny",
      reason:
        response.status === 0
          ? "upstream-unreachable"
          : streamTruncated
            ? "upstream-truncated"
            : "upstream-error",
      detail:
        response.error ??
        (streamTruncated
          ? "upstream SSE stream was truncated"
          : `upstream status ${response.status}`),
      upstreamStatus: response.status,
      upstreamBody: response.body,
    };
  }
  if (response.stream === true) {
    // Return the parsed SSE events rather than discarding them at the boundary.
    return {
      outcome: "allow",
      stream: true,
      events: response.events ?? [],
      sseRaw: response.sseRaw ?? "",
      sseClosed: response.sseClosed === true,
      upstreamStatus: response.status,
    };
  }
  return { outcome: "allow", response: response.body };
}
