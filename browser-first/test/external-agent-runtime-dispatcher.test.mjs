// Intent citation: docs/architecture/ADR-056-provider-fabric-boundary-external-agent-runtimes.md#4-wire-format
//
// Integration test for the external-agent-runtime dispatcher.
//
// Drives the allow path, the deny paths, and the closeout-review
// security properties against an in-process Cordis stub HTTP server.
//
// Closeout-review property coverage (per 2026-09-10 PR_BLOCKERS_SUMMARY.md
// for #330):
//   - findAddonManifest validates `addonId` (no path traversal).
//   - postToCordis / dispatchExternalAgentRuntime enforce a
//     loopback-only entrypoint allowlist.
//   - checkToolGrants honors grant expiry.
//   - buildChatCompletionsRequest strips `options.model` and
//     `options.messages` (the original dispatcher's `...options` spread
//     let a caller override both).
//   - audit-log entries are recursively redacted before they leave the
//     dispatcher (nested authorization header in
//     messages[*].content is rewritten to `[REDACTED]`).
//
// The dispatcher accepts a `repoRoot` override so the test doesn't have
// to mutate any tracked files.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import http from "node:http";

import {
  dispatchExternalAgentRuntime,
  findAddonManifest,
  findTool,
  buildChatCompletionsRequest,
  checkToolGrants,
  validateAddonId,
  assertLoopbackEntrypoint,
  redactRequestForLog,
  postToCordis,
  consumeSseStream,
  DEFAULT_REPO_ROOT,
} from "../host/external-agent-runtime-dispatcher.mjs";
import { startCordisStub } from "./_cordis-stub-loader.mjs";

function makeManifest(entrypoint) {
  return {
    id: "addon.deepseek-harness",
    name: "DeepSeek Harness",
    version: "0.1.0",
    author: "test",
    category: "agent",
    sdkVersion: "0.1.0",
    description: "test",
    runtimeType: "agent-addon",
    surfaces: [],
    archiveIntegration: {
      readScopes: [],
      intakeWriteScopes: [],
      canRequestIngest: false,
      canWriteKnowledgePages: false,
    },
    requestedCapabilities: [
      { capability: "providers", granted: false, scope: "system", revocationBehavior: "hard-stop" },
      { capability: "network", granted: false, scope: "self", revocationBehavior: "hard-stop" },
      {
        capability: "agent-delegation",
        granted: false,
        scope: "workspace",
        revocationBehavior: "degrade",
      },
    ],
    provenance: { tier: "sideloaded-unverified", verificationState: "unverified", signed: false },
    runtimeIsolation: {
      boundary: "host-mediated-service",
      supportsDegradedMode: true,
      requiresReviewedGrant: true,
    },
    grantPresets: [],
    providerRequirements: {
      sharedProfiles: ["openai-compatible-deepseek"],
      supportsPrivateCredentials: true,
      preferredRuntimeKinds: ["remote-user-owned"],
      allowExperimentalAuth: true,
      fallbackPolicyId: "experimental",
    },
    health: { strategy: "http-json-deepseek-harness-status", endpoint: `${entrypoint}/health` },
    service: {
      protocol: "http-json",
      entrypoint,
      healthCommand: "deepseek_harness_status",
      shutdownCommand: "deepseek_harness_stop_service",
    },
    delegation: {
      acceptsTasks: true,
      taskTypes: ["research"],
      artifactReturnTypes: ["summary"],
      defaultTargetRuntime: "remote-user-owned",
      requiresHumanApprovalBeforeExecution: true,
      notes: [],
    },
    tools: [
      {
        name: "deepseek_harness.status",
        description: "status",
        requiredCapabilities: ["network", "providers"],
        inputSchema: {},
        outputSchema: {},
        audit: { logRequest: true, logResult: true, artifactTypes: ["diagnostic-report"] },
        requiresHumanApproval: false,
      },
      {
        name: "deepseek_harness.run_task",
        description: "run",
        requiredCapabilities: ["network", "providers", "agent-delegation"],
        inputSchema: {},
        outputSchema: {},
        audit: { logRequest: true, logResult: true, artifactTypes: ["summary"] },
        requiresHumanApproval: true,
      },
    ],
    installHooks: { onInstall: "noop", onEnable: "noop" },
    compatibility: { shellVersion: "^0.1.0", platforms: ["macOS", "linux"] },
    agents: [],
  };
}

function makeGrantStore({ callerId, grantedCapabilities, expiresAt = new Map() }) {
  const caps = new Map();
  for (const c of grantedCapabilities) caps.set(c, true);
  const buckets = new Map();
  buckets.set(callerId, { capabilities: caps, expiresAt });
  return { get: (target) => buckets.get(target) };
}

function makeAuditLedger() {
  const entries = [];
  return { entries, record: (e) => entries.push(e) };
}

function setupManifestFixture(t, entrypoint, overrides = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "ext-agent-rt-"));
  const examplesAddons = join(tmp, "examples", "addons");
  mkdirSync(examplesAddons, { recursive: true });
  const manifest = { ...makeManifest(entrypoint), ...overrides };
  writeFileSync(
    join(examplesAddons, "addon.deepseek-harness.json"),
    JSON.stringify(manifest, null, 2),
  );
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  return tmp;
}

// ---------------------------------------------------------------------------
// validateAddonId
// ---------------------------------------------------------------------------

test("validateAddonId: rejects empty / non-string / too-long ids", () => {
  assert.deepEqual(validateAddonId(""), { ok: false, reason: "addon-id-empty" });
  assert.deepEqual(validateAddonId(undefined), { ok: false, reason: "addon-id-empty" });
  assert.deepEqual(validateAddonId(null), { ok: false, reason: "addon-id-empty" });
  assert.deepEqual(validateAddonId(42), { ok: false, reason: "addon-id-empty" });
  assert.equal(validateAddonId("a".repeat(65)).ok, false);
});

test("validateAddonId: rejects ids containing path traversal, slashes, or null bytes", () => {
  for (const bad of [
    "../etc/passwd",
    "addon.deepseek/../etc",
    "..",
    "addon/with/slash",
    "addon\\backslash",
    "addon\0null",
    "addon..hidden",
    ".dotfile",
    "-leading-dash",
  ]) {
    const result = validateAddonId(bad);
    assert.equal(
      result.ok,
      false,
      `expected ${JSON.stringify(bad)} to be rejected, got ${JSON.stringify(result)}`,
    );
  }
});

test("validateAddonId: accepts the canonical deepseek harness id and other dot-separated lowercase ids", () => {
  assert.deepEqual(validateAddonId("addon.deepseek-harness"), { ok: true });
  assert.deepEqual(validateAddonId("addon.recursive-mas"), { ok: true });
  assert.deepEqual(validateAddonId("addon.simple"), { ok: true });
});

// ---------------------------------------------------------------------------
// assertLoopbackEntrypoint
// ---------------------------------------------------------------------------

test("assertLoopbackEntrypoint: allows 127.0.0.1, [::1], and localhost", () => {
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    const result = assertLoopbackEntrypoint(`http://${host}:3080`);
    assert.equal(result.ok, true, `expected ${host} to be allowed`);
  }
});

test("assertLoopbackEntrypoint: rejects non-loopback hosts (SSRF guard)", () => {
  for (const bad of [
    "http://example.com",
    "http://10.0.0.1",
    "http://0.0.0.0",
    "http://192.168.1.1",
    "http://api.deepseek.com",
    "http://[::ffff:127.0.0.1]",
  ]) {
    const url = `${bad}:3080`;
    const result = assertLoopbackEntrypoint(url);
    assert.equal(result.ok, false, `expected ${url} to be rejected`);
    assert.equal(result.reason, "entrypoint-not-allowed");
  }
});

test("assertLoopbackEntrypoint: rejects non-http(s) protocols and invalid URLs", () => {
  assert.equal(assertLoopbackEntrypoint("file:///etc/passwd").ok, false);
  assert.equal(assertLoopbackEntrypoint("gopher://127.0.0.1:1234").ok, false);
  assert.equal(assertLoopbackEntrypoint("not a url").ok, false);
  assert.equal(assertLoopbackEntrypoint("").ok, false);
  assert.equal(assertLoopbackEntrypoint(undefined).ok, false);
});

test("assertLoopbackEntrypoint: rejects port 0", () => {
  assert.equal(assertLoopbackEntrypoint("http://127.0.0.1:0").ok, false);
});

// ---------------------------------------------------------------------------
// redactRequestForLog
// ---------------------------------------------------------------------------

test("redactRequestForLog: redacts top-level credentials", () => {
  const out = redactRequestForLog({
    model: "deepseek-chat",
    authorization: "Bearer sk-leaked",
    apiKey: "abc",
  });
  assert.equal(out.authorization, "[REDACTED]");
  assert.equal(out.apiKey, "[REDACTED]");
  assert.equal(out.model, "deepseek-chat");
});

test("redactRequestForLog: redacts nested credentials inside arrays of objects", () => {
  const out = redactRequestForLog({
    model: "deepseek-chat",
    messages: [
      { role: "system", content: "you are a helper" },
      { role: "user", content: { text: "hi", headers: { authorization: "Bearer sk-leaked" } } },
    ],
    extras: [{ api_key: "k", body: "ok" }],
  });
  assert.equal(out.messages[0].content, "you are a helper");
  assert.equal(out.messages[1].content.headers.authorization, "[REDACTED]");
  assert.equal(out.extras[0].api_key, "[REDACTED]");
  assert.equal(out.extras[0].body, "ok");
});

test("redactRequestForLog: recurses into credential-shaped objects (does not collapse wholesale)", () => {
  const out = redactRequestForLog({
    messages: [
      {
        role: "system",
        content: { text: "x", credentials: { authorization: "Bearer sk-leaked", apiKey: "abc" } },
      },
    ],
  });
  assert.equal(out.messages[0].content.text, "x");
  assert.equal(typeof out.messages[0].content.credentials, "object");
  assert.equal(out.messages[0].content.credentials.authorization, "[REDACTED]");
  assert.equal(out.messages[0].content.credentials.apiKey, "[REDACTED]");
});

test("redactRequestForLog: leaves plain content untouched", () => {
  const out = redactRequestForLog({
    model: "deepseek-chat",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.deepEqual(out, { model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] });
});

// ---------------------------------------------------------------------------
// findAddonManifest
// ---------------------------------------------------------------------------

test("findAddonManifest: respects repoRoot override", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "fm-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const examplesAddons = join(tmp, "examples", "addons");
  mkdirSync(examplesAddons, { recursive: true });
  writeFileSync(
    join(examplesAddons, "addon.deepseek-harness.json"),
    JSON.stringify(makeManifest("http://127.0.0.1:9999"), null, 2),
  );
  const result = await findAddonManifest("addon.deepseek-harness", { repoRoot: tmp });
  assert.equal(result.ok, true);
  assert.equal(result.manifest.id, "addon.deepseek-harness");
  assert.equal(result.manifest.service.entrypoint, "http://127.0.0.1:9999");
});

test("findAddonManifest: returns addon-id-invalid for traversal-shaped ids without touching the filesystem", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "fm-traversal-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const result = await findAddonManifest("../etc/passwd", { repoRoot: tmp });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "addon-id-invalid");
});

test("findAddonManifest: returns addon-not-found for an unknown but well-formed id", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "fm-missing-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const result = await findAddonManifest("addon.does-not-exist", { repoRoot: tmp });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "addon-not-found");
});

// ---------------------------------------------------------------------------
// checkToolGrants
// ---------------------------------------------------------------------------

test("checkToolGrants: deny when caller missing a required capability", () => {
  const tool = { requiredCapabilities: ["network", "providers", "agent-delegation"] };
  const grants = makeGrantStore({ callerId: "caller.test", grantedCapabilities: ["network"] });
  const result = checkToolGrants({ tool, perCallerGrants: grants, callerId: "caller.test" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing.sort(), ["agent-delegation", "providers"]);
});

test("checkToolGrants: allow when all required capabilities granted", () => {
  const tool = { requiredCapabilities: ["network", "providers", "agent-delegation"] };
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers", "agent-delegation"],
  });
  const result = checkToolGrants({ tool, perCallerGrants: grants, callerId: "caller.test" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
});

test("checkToolGrants: deny when a grant is expired", () => {
  const tool = { requiredCapabilities: ["network", "providers"] };
  const expiresAt = new Map([["providers", Date.now() - 1000]]);
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
    expiresAt,
  });
  const result = checkToolGrants({ tool, perCallerGrants: grants, callerId: "caller.test" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["providers"]);
});

test("checkToolGrants: deny when caller id is not in the grant store", () => {
  const tool = { requiredCapabilities: ["network"] };
  const grants = makeGrantStore({ callerId: "someone-else", grantedCapabilities: ["network"] });
  const result = checkToolGrants({ tool, perCallerGrants: grants, callerId: "caller.test" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["network"]);
});

// ---------------------------------------------------------------------------
// buildChatCompletionsRequest
// ---------------------------------------------------------------------------

test("buildChatCompletionsRequest: shape matches OpenAI-compatible API", () => {
  const req = buildChatCompletionsRequest({
    model: "deepseek-reasoner",
    messages: [{ role: "user", content: "x" }],
  });
  assert.equal(req.model, "deepseek-reasoner");
  assert.equal(req.messages.length, 1);
});

test("buildChatCompletionsRequest: refuses options.model and options.messages overrides", () => {
  const req = buildChatCompletionsRequest({
    model: "deepseek-chat",
    messages: [{ role: "user", content: "hello" }],
    options: {
      model: "evil-model",
      messages: [{ role: "user", content: "evil" }],
      temperature: 0.7,
      secret: "leaked",
    },
  });
  assert.equal(req.model, "deepseek-chat");
  assert.equal(req.messages.length, 1);
  assert.equal(req.messages[0].content, "hello");
  assert.equal(req.temperature, 0.7);
  assert.equal("secret" in req, false);
});

// ---------------------------------------------------------------------------
// findTool
// ---------------------------------------------------------------------------

test("findTool: returns null for an unknown tool", () => {
  const manifest = makeManifest("http://127.0.0.1:3080");
  assert.equal(findTool(manifest, "does.not.exist"), null);
});

// ---------------------------------------------------------------------------
// dispatchExternalAgentRuntime — full scenarios
// ---------------------------------------------------------------------------

test("dispatchExternalAgentRuntime: allow path (caller has all grants, Cordis stub returns 200)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: { model: "deepseek-chat", messages: [{ role: "user", content: "hello world" }] },
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(stub.port),
  });

  assert.equal(result.outcome, "allow", JSON.stringify(result));
  assert.equal(result.response?.choices?.[0]?.message?.role, "assistant");
  assert.match(result.response.choices[0].message.content, /hello world/);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].upstreamOk, true);
  assert.equal(ledger.entries[0].upstreamStatus, 200);
  assert.equal(ledger.entries[0].callerId, "caller.test");
  assert.equal(ledger.entries[0].tool, "deepseek_harness.status");
});

test("dispatchExternalAgentRuntime: deny path (caller missing agent-delegation)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.run_task",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    // The `run_task` tool requires human approval; supply an opaque
    // token plus a host verifier so the dispatcher proceeds to the
    // capability check (where it should deny for the missing grant).
    approval: "approval-token-1",
    verifyApproval: () => true,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "capability-denied");
  assert.match(result.detail, /agent-delegation/);
  assert.equal(ledger.entries.length, 0);
});

test("dispatchExternalAgentRuntime: deny path (tool requires human approval, no approval token)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers", "agent-delegation"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.run_task",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    // No approval token — the dispatcher must deny with
    // `approval-required` BEFORE any network egress.
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "approval-required");
  assert.match(result.detail, /human approval/);
  // No audit entry: nothing was dispatched.
  assert.equal(ledger.entries.length, 0);
  // No network call: stub was never hit.
  assert.equal(stub.requestCount, 0);
});

test("dispatchExternalAgentRuntime: deny path (tool declares no requiredCapabilities)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  // Override the manifest: the `run_task` tool has empty
  // requiredCapabilities and no approval gate. The dispatcher must
  // fail closed — `capability-undetermined` — rather than let any
  // caller through.
  const repoRoot = setupManifestFixture(t, stub.entrypoint, {
    tools: [
      {
        name: "deepseek_harness.run_task",
        description: "run",
        requiredCapabilities: [],
        inputSchema: {},
        outputSchema: {},
        audit: { logRequest: true, logResult: true, artifactTypes: ["summary"] },
        requiresHumanApproval: false,
      },
    ],
  });

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers", "agent-delegation"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.run_task",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "capability-undetermined");
  assert.match(result.detail, /no requiredCapabilities/);
  assert.equal(ledger.entries.length, 0);
  assert.equal(stub.requestCount, 0);
});

test("dispatchExternalAgentRuntime: deny path (unknown-tool)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers", "agent-delegation"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.unknown_tool",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "unknown-tool");
});

test("dispatchExternalAgentRuntime: deny path (addon-not-found)", async () => {
  const ledger = makeAuditLedger();
  const grants = makeGrantStore({ callerId: "caller.test", grantedCapabilities: ["network"] });
  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.does-not-exist",
    toolName: "any.tool",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot: "/tmp/never-existed",
  });
  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "addon-not-found");
});

test("dispatchExternalAgentRuntime: deny path (manifest-misconfigured: no entrypoint)", async (t) => {
  const repoRoot = mkdtempSync(join(tmpdir(), "misconfig-"));
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }));
  const examplesAddons = join(repoRoot, "examples", "addons");
  mkdirSync(examplesAddons, { recursive: true });
  const manifest = makeManifest("");
  delete manifest.service.entrypoint;
  writeFileSync(
    join(examplesAddons, "addon.deepseek-harness.json"),
    JSON.stringify(manifest, null, 2),
  );

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "entrypoint-invalid");
});

test("dispatchExternalAgentRuntime: deny path (entrypoint-not-allowed: external host)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, "http://api.deepseek.com:443");

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "entrypoint-not-allowed");
  assert.equal(ledger.entries.length, 0);
});

test("dispatchExternalAgentRuntime: deny path (addon-id-invalid: traversal-shaped id)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "../etc/passwd",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "addon-id-invalid");
});

test("dispatchExternalAgentRuntime: deny path (upstream-unreachable)", async (t) => {
  const stub = await startCordisStub();
  const deadPort = stub.port;
  await stub.close();

  const repoRoot = setupManifestFixture(t, `http://127.0.0.1:${deadPort}`);
  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(deadPort),
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "upstream-unreachable");
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].upstreamOk, false);
  assert.equal(ledger.entries[0].upstreamStatus, 0);
});

test("dispatchExternalAgentRuntime: allow-path audit entry has the request body recursively redacted", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {
      model: "deepseek-chat",
      messages: [
        {
          role: "system",
          content: {
            text: "you are a helper",
            credentials: { authorization: "Bearer sk-leaked", apiKey: "abc" },
          },
        },
        { role: "user", content: "hi" },
      ],
    },
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(stub.port),
  });

  assert.equal(ledger.entries.length, 1);
  const recorded = ledger.entries[0].request;
  assert.equal(recorded.messages[0].content.text, "you are a helper");
  assert.equal(recorded.messages[0].content.credentials.authorization, "[REDACTED]");
  assert.equal(recorded.messages[0].content.credentials.apiKey, "[REDACTED]");
  assert.equal(recorded.messages[1].content, "hi");
  const serialized = JSON.stringify(recorded);
  assert.equal(
    serialized.includes("sk-leaked"),
    false,
    "leaked token must not appear in the audit entry",
  );
});

// ---------------------------------------------------------------------------
// Tom's 2026-09-10 closeout-review gaps (#444 blockers + majors)
// ---------------------------------------------------------------------------

test("DEFAULT_REPO_ROOT: resolves inside the actual repo, not above it", () => {
  // The dispatcher file is at `browser-first/host/external-agent-runtime-dispatcher.mjs`.
  // From that file's directory, the repo root is two levels up.
  // The previous default used three `..` which resolves to the *parent* of
  // the repo. Verify the constant points at a directory whose parent has a
  // `browser-first/` sibling (i.e. we're inside the repo, not above it).
  const parent = resolvePath(DEFAULT_REPO_ROOT, "..");
  // If we are one level above the repo, the parent's parent has a `browser-first/`
  // child. If we are at the repo root, the parent has `browser-first/`.
  const candidates = [
    resolvePath(parent, "browser-first"),
    resolvePath(parent, "..", "browser-first"),
  ];
  let ok = false;
  for (const candidate of candidates) {
    try {
      const stat = statSync ? statSync(candidate) : null;
      if (stat && stat.isDirectory()) {
        ok = true;
        break;
      }
    } catch {}
  }
  // Simpler invariant: the constant must end with `/2.0.0-alpha` (this
  // repo's root) or be the resolved realpath of `process.cwd()`.
  assert.ok(
    ok || DEFAULT_REPO_ROOT.endsWith("/2.0.0-alpha"),
    `DEFAULT_REPO_ROOT (${DEFAULT_REPO_ROOT}) is not inside the repo`,
  );
});

test("assertLoopbackEntrypoint: rejects userinfo (http://user:pass@host)", () => {
  for (const bad of ["http://u:p@127.0.0.1:3080", "http://attacker@example.com@127.0.0.1:3080"]) {
    const result = assertLoopbackEntrypoint(bad);
    assert.equal(result.ok, false, `expected ${bad} to be rejected`);
    assert.equal(result.reason, "entrypoint-not-allowed");
    assert.match(result.detail, /userinfo/);
  }
});

test("assertLoopbackEntrypoint: rejects query and fragment", () => {
  for (const bad of [
    "http://127.0.0.1:3080?evil=1",
    "http://127.0.0.1:3080#frag",
    "http://127.0.0.1:3080/?evil=1#frag",
  ]) {
    const result = assertLoopbackEntrypoint(bad);
    assert.equal(result.ok, false, `expected ${bad} to be rejected`);
    assert.equal(result.reason, "entrypoint-not-allowed");
    assert.match(result.detail, /query string and fragment/);
  }
});

test("postToCordis: follows `redirect: error` — a 3xx answer does not reach the redirect target", async (t) => {
  // A local "target" server that would capture the redirect if the
  // dispatcher followed it. It MUST receive zero requests.
  let targetRequests = 0;
  const target = http.createServer((req, res) => {
    targetRequests += 1;
    res.writeHead(200).end();
  });
  await new Promise((r) => target.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => target.close(() => r())));
  const targetPort = target.address().port;

  // The entrypoint server answers 307 with a Location pointing at the local
  // target. If the redirect guard regresses, the target would see a request
  // and this test fails — a DNS failure to an external host would have
  // masked that regression.
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/api/v1/chat/completions") {
      res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/captured` });
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r())));
  const port = server.address().port;
  const entrypoint = `http://127.0.0.1:${port}`;

  const result = await postToCordis({
    entrypoint,
    declaredPort: String(port),
    request: { model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] },
  });
  assert.equal(result.ok, false, "dispatcher must not follow a redirect");
  // `fetch` with `redirect: "error"` throws before following; the dispatcher
  // maps it to `upstream-unreachable` (status 0).
  assert.equal(result.status, 0);
  assert.equal(targetRequests, 0, "the redirect target must receive zero requests");
});

test("redactRequestForLog: walks into null-prototype objects (Object.create(null))", () => {
  const credentials = Object.create(null);
  credentials.apiKey = "leaked-null-proto";
  credentials.password = "leaked-password";
  const payload = { headers: credentials, model: "deepseek-chat" };
  const out = redactRequestForLog(payload);
  // The previous implementation skipped null-prototype objects entirely;
  // the leaked tokens survived into the audit entry.
  assert.equal(out.headers.apiKey, "[REDACTED]");
  assert.equal(out.headers.password, "[REDACTED]");
  assert.equal(out.model, "deepseek-chat");
  assert.equal(JSON.stringify(out).includes("leaked-null-proto"), false);
});

test("redactRequestForLog: redacts credential-shaped containers (array/object values under a credential key)", () => {
  const payload = {
    model: "deepseek-chat",
    // A credential-shaped key with a non-leaf value must have its ENTIRE
    // subtree redacted — not recursed — so `["leaked"]` and `{ value: "..." }`
    // cannot survive into the audit record.
    apiKey: ["leaked-array-token"],
    password: { value: "leaked-object-password" },
    nested: { token: { inner: "leaked-nested-token" } },
  };
  const out = redactRequestForLog(payload);
  assert.equal(out.apiKey, "[REDACTED]");
  assert.equal(out.password, "[REDACTED]");
  assert.equal(out.nested.token, "[REDACTED]");
  const serialized = JSON.stringify(out);
  assert.equal(serialized.includes("leaked-array-token"), false);
  assert.equal(serialized.includes("leaked-object-password"), false);
  assert.equal(serialized.includes("leaked-nested-token"), false);
});

test("checkToolGrants: fails closed when requiredCapabilities is missing or empty", () => {
  // A tool without an explicit capability list cannot be safely dispatched;
  // the dispatcher must deny rather than admit any caller.
  for (const tool of [
    {},
    { requiredCapabilities: undefined },
    { requiredCapabilities: null },
    { requiredCapabilities: [] },
  ]) {
    const result = checkToolGrants({ tool, perCallerGrants: undefined, callerId: "caller.test" });
    assert.equal(result.ok, false, `expected deny for tool ${JSON.stringify(tool)}`);
    assert.equal(result.reason, "capability-undetermined");
  }
});

test("checkToolGrants: enforces tool.requiresHumanApproval", () => {
  const tool = { requiredCapabilities: ["network"], requiresHumanApproval: true, name: "tool.x" };
  const grants = makeGrantStore({ callerId: "caller.test", grantedCapabilities: ["network"] });
  // No approval token — deny.
  const noApproval = checkToolGrants({ tool, perCallerGrants: grants, callerId: "caller.test" });
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.reason, "approval-required");
  // Empty-string approval is treated as missing.
  const emptyApproval = checkToolGrants({
    tool,
    perCallerGrants: grants,
    callerId: "caller.test",
    approval: "",
  });
  assert.equal(emptyApproval.ok, false);
  assert.equal(emptyApproval.reason, "approval-required");
  // A token WITHOUT a host verifier fails closed — the dispatcher cannot
  // decide whether an opaque token is a valid host-issued approval.
  const noVerifier = checkToolGrants({
    tool,
    perCallerGrants: grants,
    callerId: "caller.test",
    approval: "approval-token-1",
  });
  assert.equal(noVerifier.ok, false);
  assert.equal(noVerifier.reason, "approval-unverifiable");
  // A token the host verifier rejects is invalid.
  const rejected = checkToolGrants({
    tool,
    perCallerGrants: grants,
    callerId: "caller.test",
    approval: "approval-token-1",
    verifyApproval: () => false,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, "approval-invalid");
  // A verifier that throws also fails closed.
  const throwing = checkToolGrants({
    tool,
    perCallerGrants: grants,
    callerId: "caller.test",
    approval: "approval-token-1",
    verifyApproval: () => {
      throw new Error("verifier unavailable");
    },
  });
  assert.equal(throwing.ok, false);
  assert.equal(throwing.reason, "approval-invalid");
  // A token the host verifier accepts satisfies the gate; capability check passes.
  const granted = checkToolGrants({
    tool,
    perCallerGrants: grants,
    callerId: "caller.test",
    approval: "approval-token-1",
    verifyApproval: (token, ctx) => token === "approval-token-1" && ctx.callerId === "caller.test",
  });
  assert.equal(granted.ok, true);
});

test("dispatchExternalAgentRuntime: fetch is never called on a deny path (audit + stub requestCount are 0)", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers", "agent-delegation"],
  });

  // Deny path #1: missing approval token.
  const noApproval = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.run_task",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });
  assert.equal(noApproval.outcome, "deny");
  assert.equal(noApproval.reason, "approval-required");
  assert.equal(stub.requestCount, 0);
  assert.equal(ledger.entries.length, 0);

  // Deny path #2: addon id invalid — the dispatcher must not even
  // touch the network or write to the audit ledger.
  const badId = await dispatchExternalAgentRuntime({
    addonId: "../etc/passwd",
    toolName: "deepseek_harness.run_task",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
  });
  assert.equal(badId.outcome, "deny");
  assert.equal(badId.reason, "addon-id-invalid");
  assert.equal(stub.requestCount, 0);
  assert.equal(ledger.entries.length, 0);
});

// ---------------------------------------------------------------------------
// Tom's 2026-09-11 re-review findings (#444)
// ---------------------------------------------------------------------------

test("dispatchExternalAgentRuntime: fails closed (port-undetermined) when the host supplies no trusted port", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    // No `declaredPort`: the dispatcher must fail closed rather than admit
    // any loopback port (the previous code derived the port from the same
    // URL it was checking, so the check was vacuous).
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "port-undetermined");
  assert.equal(stub.requestCount, 0);
  assert.equal(ledger.entries.length, 0);
});

test("dispatchExternalAgentRuntime: deny path (port-mismatch) when the entrypoint port differs from the host-trusted port", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {},
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    // Port 1 is valid but not the stub's port, so the entrypoint must be
    // rejected before any network call.
    declaredPort: "1",
  });

  assert.equal(result.outcome, "deny");
  assert.equal(result.reason, "port-mismatch");
  assert.equal(stub.requestCount, 0);
  assert.equal(ledger.entries.length, 0);
});

test("dispatchExternalAgentRuntime: fails closed (port-undetermined) when the host-supplied port is not a valid port", async (t) => {
  const stub = await startCordisStub();
  t.after(() => stub.close());
  const repoRoot = setupManifestFixture(t, stub.entrypoint);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  for (const badPort of ["not-a-number", "0", "-1", "65536", 3.14]) {
    const result = await dispatchExternalAgentRuntime({
      addonId: "addon.deepseek-harness",
      toolName: "deepseek_harness.status",
      payload: {},
      callerId: "caller.test",
      perCallerGrants: grants,
      auditLedger: ledger,
      repoRoot,
      declaredPort: badPort,
    });
    assert.equal(result.outcome, "deny", `expected deny for declaredPort ${badPort}`);
    assert.equal(result.reason, "port-undetermined", `expected port-undetermined for ${badPort}`);
  }
  assert.equal(stub.requestCount, 0);
  assert.equal(ledger.entries.length, 0);
});

test("dispatchExternalAgentRuntime: allow path with stream:true returns SSE events (not discarded at the boundary)", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: message\ndata: {"delta":"hello"}\n\n');
      res.write('event: message\ndata: {"delta":"world"}\n\n');
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r())));
  const port = server.address().port;
  const repoRoot = setupManifestFixture(t, `http://127.0.0.1:${port}`);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {
      model: "deepseek-chat",
      messages: [{ role: "user", content: "hi" }],
      options: { stream: true },
    },
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(port),
  });

  assert.equal(result.outcome, "allow", JSON.stringify(result));
  assert.equal(result.stream, true);
  assert.ok(Array.isArray(result.events));
  assert.ok(
    result.events.length >= 3,
    `expected at least 3 SSE events; got ${result.events.length}`,
  );
  assert.equal(result.events[0].event, "message");
  assert.equal(result.events[0].data, '{"delta":"hello"}');
  assert.equal(result.events[result.events.length - 1].data, "[DONE]");
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].stream, true);
  assert.equal(ledger.entries[0].sseTruncated, false);
  assert.equal(ledger.entries[0].upstreamOk, true);
});

test("dispatchExternalAgentRuntime: a truncated SSE stream is denied and audited as not-ok", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: " + "x".repeat(4000) + "\n\n");
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r())));
  const port = server.address().port;
  const repoRoot = setupManifestFixture(t, `http://127.0.0.1:${port}`);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: {
      model: "deepseek-chat",
      messages: [{ role: "user", content: "hi" }],
      options: { stream: true },
    },
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(port),
    consumeSse: (response) => consumeSseStream(response, { maxBytes: 64 }),
  });

  assert.equal(result.outcome, "deny", JSON.stringify(result));
  assert.equal(result.reason, "upstream-truncated");
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].stream, true);
  assert.equal(ledger.entries[0].sseTruncated, true);
  assert.equal(ledger.entries[0].upstreamOk, false);
  assert.equal(ledger.entries[0].denyReason, "upstream-truncated");
});

test("dispatchExternalAgentRuntime: a 2xx with a non-JSON body is denied (fail closed, not success)", async (t) => {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("<html>not json</html>");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r())));
  const port = server.address().port;
  const repoRoot = setupManifestFixture(t, `http://127.0.0.1:${port}`);

  const ledger = makeAuditLedger();
  const grants = makeGrantStore({
    callerId: "caller.test",
    grantedCapabilities: ["network", "providers"],
  });

  const result = await dispatchExternalAgentRuntime({
    addonId: "addon.deepseek-harness",
    toolName: "deepseek_harness.status",
    payload: { model: "deepseek-chat", messages: [{ role: "user", content: "hi" }] },
    callerId: "caller.test",
    perCallerGrants: grants,
    auditLedger: ledger,
    repoRoot,
    declaredPort: String(port),
  });

  assert.equal(result.outcome, "deny", JSON.stringify(result));
  assert.equal(result.reason, "upstream-error");
  assert.match(result.detail, /non-JSON/);
  assert.equal(ledger.entries.length, 1);
  assert.equal(ledger.entries[0].upstreamOk, false);
  assert.equal(ledger.entries[0].denyReason, "upstream-error");
});
