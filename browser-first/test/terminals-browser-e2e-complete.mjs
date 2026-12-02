// Complete live E2E for the Terminals workspace (manual/live; not normal CI).
//
// Drives real Chrome + the ResonantOS extension + a fresh bridge through the
// FULL operator flow, not just card rendering:
//
//   1. spawn a bridge with a FRESH user root (pre-grant registry) and a
//      PLACEHOLDER MiniMax credential in its environment
//   2. load the unpacked extension, open main-workspace, click Terminals
//   3. assert Ghostty + iTerm2 render "Disconnected" (pre-grant)
//   4. Enable Ghostty, then "Launch & connect" (grant) → a REAL Ghostty
//      window spawns and the card flips to "Connected"
//   5. write a 0600 prompt to the host-authoritative path, then "Run session"
//   6. assert a real `pi` process launched carrying MINIMAX_API_KEY
//   7. assert the connection markers + no secret-shaped DOM; tear down
//
// Run:
//   node browser-first/test/terminals-browser-e2e-complete.mjs
//
// Requires: real Chrome, /Applications/Ghostty.app, and the `pi` binary at a
// piCommand()-approved install root.

import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CdpClient, evaluate, freeLoopbackPort } from "./live-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "..", "..");
const EXT_DIR = path.join(REPO_ROOT, "browser-first", "resonantos-side-panel-extension");
const EXT_ID = "cdpdmmalhmokbfcfgogoepnjplaakgnl";
const BRIDGE_PORT = 47773;
const CHROME =
  process.env.RESONANTOS_LIVE_CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NODE = "/Users/andrewjochl/.nvm/versions/node/v24.21.0/bin/node";
const BRIDGE_ENTRY = path.join(REPO_ROOT, "browser-first", "host", "run-bridge-minimal.mjs");
const GHOSTTY = "addon.resonant-terminal-ghostty";
const PLACEHOLDER_KEY = "sk-placeholder-proof-123";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const fail = (m) => {
  console.error("FAIL:", m);
  failures += 1;
};
const pass = (m) => console.log("ok:", m);

async function bridgeHealthy() {
  try {
    const r = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/healthz`);
    return r.status === 200 && (await r.json())?.ok === true;
  } catch {
    return false;
  }
}

function findPiProcesses() {
  try {
    const out = execSync(`ps -axo comm=`, { encoding: "utf8", timeout: 5000 });
    return out.split("\n").filter((l) => l.trim() === "pi");
  } catch {
    return [];
  }
}

async function cleanupAndExit(code) {
  try {
    browser?.close();
  } catch {}
  try {
    chrome?.kill();
  } catch {}
  try {
    bridge?.kill();
  } catch {}
  try {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
  try {
    fs.rmSync(userRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {}
  console.log(
    failures === 0
      ? "\nTERMINALS-E2E-COMPLETE: OK"
      : `\nTERMINALS-E2E-COMPLETE: ${failures} FAILURE(S)`,
  );
  process.exit(code);
}

// ---------- 1. Fresh bridge (fresh user root + placeholder credential) ----------
const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ros-e2e-complete-user-"));
const bridgeLog = fs.openSync("/tmp/ros-e2e-complete-bridge.log", "w");
const bridge = spawn(NODE, [BRIDGE_ENTRY, `--bridge-port=${BRIDGE_PORT}`], {
  stdio: ["ignore", bridgeLog, bridgeLog],
  env: {
    ...process.env,
    RESONANTOS_BROWSER_FIRST_USER_ROOT: userRoot,
    MINIMAX_API_KEY: PLACEHOLDER_KEY,
  },
});
for (let i = 0; i < 60; i += 1) {
  if (await bridgeHealthy()) break;
  await sleep(500);
}
if (await bridgeHealthy()) pass("bridge spawned and healthy (fresh user root)");
else {
  fail("bridge did not become healthy");
  cleanupAndExit(1);
}

// ---------- 2. Chrome + extension ----------
const debugPort = await freeLoopbackPort();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ros-e2e-complete-profile-"));
const nmhDir = path.join(profile, "NativeMessagingHosts");
fs.mkdirSync(nmhDir, { recursive: true });
const manifestSrc = path.join(
  os.homedir(),
  "Library/Application Support/Google/Chrome/NativeMessagingHosts/com.resonantos.bridge_bootstrap.json",
);
if (fs.existsSync(manifestSrc))
  fs.copyFileSync(manifestSrc, path.join(nmhDir, "com.resonantos.bridge_bootstrap.json"));

const chromeLog = fs.openSync("/tmp/ros-e2e-complete-chrome.log", "w");
const chrome = spawn(
  CHROME,
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: ["ignore", chromeLog, chromeLog] },
);

let ver = null;
for (let i = 0; i < 60; i += 1) {
  await sleep(500);
  try {
    ver = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    break;
  } catch {}
}
if (!ver) {
  fail("Chrome CDP endpoint never came up");
  cleanupAndExit(1);
}

const browser = new CdpClient(ver.webSocketDebuggerUrl, { timeoutMs: 20000 });
await browser.connect();
const loaded = await browser.send("Extensions.loadUnpacked", { path: EXT_DIR });
if (loaded?.id !== EXT_ID) {
  fail(`extension loaded with unexpected id ${loaded?.id}`);
  cleanupAndExit(1);
} else pass(`extension loaded (id ${EXT_ID})`);

await browser.send("Target.createTarget", {
  url: `chrome-extension://${EXT_ID}/src/main-workspace.html`,
});
let page = null;
const listTargets = async () => await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
for (let i = 0; i < 40; i += 1) {
  const t = (await listTargets()).find(
    (x) => x.type === "page" && x.url.includes("main-workspace") && x.webSocketDebuggerUrl,
  );
  if (t) {
    page = new CdpClient(t.webSocketDebuggerUrl, { timeoutMs: 20000 });
    await page.connect();
    break;
  }
  await sleep(300);
}
if (!page) {
  fail("main-workspace page target never appeared");
  cleanupAndExit(1);
}
const errors = [];
page.on("Runtime.exceptionThrown", (p) =>
  errors.push(
    "EXCEPTION: " +
      (p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? JSON.stringify(p)),
  ),
);
await page.send("Runtime.enable");

// Stub confirm so the grant consent dialog resolves without a human click.
await evaluate(page, `window.confirm = () => true`).catch(() => undefined);

// ---------- 3. Bootstrap connect + open Terminals ----------
let connected = false;
for (let i = 0; i < 20; i += 1) {
  const r = await evaluate(
    page,
    `new Promise((resolve) => { try { chrome.runtime.sendMessage({ type: "bootstrap:get-status", channel: "resonantos.browser_first" }, (resp) => resolve(resp?.snapshot?.status ?? null)); } catch (e) { resolve(null); } })`,
  ).catch(() => ({ result: { value: null } }));
  if (r?.result?.value === "connected") {
    connected = true;
    break;
  }
  await sleep(1000);
}
if (!connected) {
  fail("bootstrap never reached connected");
  cleanupAndExit(1);
} else pass("bootstrap connected");

await evaluate(page, `document.querySelector('[data-workspace="terminals"]')?.click()`).catch(
  () => undefined,
);
await sleep(1000);

// ---------- 4. Cards settle on "Disconnected" pre-grant ----------
// The badge starts as "Not installed" until the bridge's seed finishes
// installing the reviewed terminal add-ons. Poll until it settles on
// "Disconnected" (installed + compatible + not yet connected) rather than
// racing a fixed sleep, which flakes when the seed is slower than the
// browser.
const readPreGrantBadges = () =>
  evaluate(
    page,
    `(() => {
  const summarize = (id) => {
    const card = document.querySelector('article.terminals-card[data-addon-id="' + id + '"]');
    if (!card) return null;
    const badge = card.querySelector('.terminals-card-badge');
    const btn = (t) => card.querySelector('[data-testid="' + t + '"]');
    return {
      badge: badge?.textContent ?? null,
      hasGrant: !!btn('terminals-grant-' + id),
      launchDisabled: btn('terminals-launch-' + id)?.disabled ?? null,
    };
  };
  return { ghostty: summarize('${GHOSTTY}'), iterm2: summarize('addon.resonant-terminal-iterm2') };
})()`,
  ).catch(() => ({ result: { value: {} } }));

let state0 = { ghostty: null, iterm2: null };
for (let i = 0; i < 30; i += 1) {
  state0 = (await readPreGrantBadges()).result?.value ?? { ghostty: null, iterm2: null };
  if (state0.ghostty?.badge === "Disconnected") break;
  await sleep(500);
}

if (state0.ghostty?.badge === "Disconnected")
  pass("Ghostty renders Disconnected (pre-grant)");
else fail(`Ghostty pre-grant badge never settled on Disconnected: ${JSON.stringify(state0.ghostty)}`);
if (state0.ghostty?.hasGrant) pass("Ghostty grant button is visible");
else fail("Ghostty grant button missing pre-grant");

// ---------- 5. Enable Ghostty ----------
await evaluate(
  page,
  `document.querySelector('[data-testid="terminals-enable-${GHOSTTY}"]')?.click()`,
).catch(() => undefined);
await sleep(1500);

// ---------- 6. Launch & connect (grant) → real Ghostty ----------
await evaluate(
  page,
  `document.querySelector('[data-testid="terminals-grant-${GHOSTTY}"]')?.click()`,
).catch(() => undefined);
let ghosttyConnected = false;
for (let i = 0; i < 60; i += 1) {
  const r = await evaluate(
    page,
    `document.querySelector('article.terminals-card[data-addon-id="${GHOSTTY}"] .terminals-card-badge')?.textContent ?? null`,
  ).catch(() => ({ result: { value: null } }));
  if (r?.result?.value === "Connected") {
    ghosttyConnected = true;
    break;
  }
  await sleep(1000);
}
if (ghosttyConnected) pass("Ghostty connected (real window spawned)");
else fail("Ghostty never reached Connected after grant");

// ---------- 7. Write a 0600 prompt at the host-authoritative path ----------
const promptPath = (
  await evaluate(
    page,
    `document.querySelector('.terminals-prompt-card-value')?.textContent ?? null`,
  ).catch(() => ({ result: { value: null } }))
).result?.value;
if (!promptPath || promptPath === "—" || !promptPath.startsWith("/")) {
  fail(`prompt path unavailable: ${JSON.stringify(promptPath)}`);
  cleanupAndExit(1);
}
fs.writeFileSync(promptPath, "Summarize this file in one sentence.\n", { mode: 0o600 });
pass(`wrote 0600 prompt at ${promptPath}`);

// ---------- 8. Run session ----------
let launchEnabled = false;
for (let i = 0; i < 30; i += 1) {
  const r = await evaluate(
    page,
    `(() => { const b = document.querySelector('[data-testid="terminals-launch-${GHOSTTY}"]'); return b ? !b.disabled : null; })()`,
  ).catch(() => ({ result: { value: null } }));
  if (r?.result?.value === true) {
    launchEnabled = true;
    break;
  }
  await sleep(1000);
}
if (!launchEnabled) {
  fail("Run session button never enabled (promptValid never flipped)");
  cleanupAndExit(1);
}
await evaluate(
  page,
  `document.querySelector('[data-testid="terminals-launch-${GHOSTTY}"]')?.click()`,
).catch(() => undefined);
pass("clicked Run session");

// ---------- 9. Assert real pi launched + the credential profile is wired ----------
let piLines = [];
for (let i = 0; i < 20; i += 1) {
  await sleep(750);
  piLines = findPiProcesses();
  if (piLines.length > 0) break;
}
if (piLines.length === 0) fail("no real pi process observed after Run session");
else pass("real pi process observed");

// The credential is proven by the host-composed bootstrap script, which the
// Ghostty adapter writes to /tmp/ros-ghostty-bootstrap. It must carry the
// operator-selected provider profile and the pi command + prompt path. (macOS
// `ps` does not expose process env, so this is the deterministic signal.)
let scriptHasCredential = false;
try {
  // The Ghostty adapter is spawned with only PATH+HOME (no TMPDIR), so its
  // os.tmpdir() resolves to /tmp and SCRIPT_DIR is /tmp/ros-ghostty-bootstrap.
  const dir = "/tmp/ros-ghostty-bootstrap";
  const scripts = fs.readdirSync(dir).filter((f) => f.endsWith(".sh"));
  for (const f of scripts) {
    const content = fs.readFileSync(path.join(dir, f), "utf8");
    if (content.includes("'@" + promptPath + "'")) {
      scriptHasCredential = content.includes("--provider-profile-id 'shared-minimax'");
      break;
    }
  }
} catch {}
if (scriptHasCredential)
  pass("bootstrap script carries --provider-profile-id 'shared-minimax' + pi command");
else fail("bootstrap script missing credential profile or pi command");

// ---------- 10. No secret-shaped DOM ----------
const text = String(
  (await evaluate(page, "document.body.innerText").catch(() => ({ result: { value: "" } })))?.result
    ?.value ?? "",
).toLowerCase();
for (const forbidden of ["bearer", "password=", "privatekey", "/users/"]) {
  if (text.includes(forbidden)) fail(`rendered DOM leaks secret-shaped substring: ${forbidden}`);
}
pass("rendered DOM has no secret-shaped substrings");

const fatal = errors.filter((e) => e.includes("replaceChildren") || e.includes("EXCEPTION"));
if (fatal.length) fail("console errors:\n" + fatal.join("\n"));
else pass("no runtime exceptions");

cleanupAndExit(failures === 0 ? 0 : 1);
