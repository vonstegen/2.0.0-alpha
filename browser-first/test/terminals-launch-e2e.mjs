// Full E2E test that ACTUALLY launches terminals and verifies connection
import { spawn } from "node:child_process";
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
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;
const CHROME = process.env.RESONANTOS_LIVE_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NODE = "/Users/andrewjochl/.nvm/versions/node/v24.21.0/bin/node";
const BRIDGE_ENTRY = path.join(REPO_ROOT, "browser-first", "host", "run-bridge-minimal.mjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const fail = (msg) => {
  console.error("FAIL:", msg);
  failures += 1;
};
const pass = (msg) => console.log("✓", msg);

async function bridgeIsHealthy() {
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    if (r.status !== 200) return false;
    return (await r.json())?.ok === true;
  } catch {
    return false;
  }
}

async function getTokens() {
  const configPath = path.join(EXT_DIR, "src", "bridge-config.generated.js");
  if (!fs.existsSync(configPath)) return null;

  const content = fs.readFileSync(configPath, "utf-8");
  const bridgeToken = content.match(/"bridgeToken":"([^"]+)"/)?.[1];
  const bootstrapToken = content.match(/"capabilityBootstrapToken":"([^"]+)"/)?.[1];

  if (!bridgeToken || !bootstrapToken) return null;

  // Get capability token
  const r = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": bridgeToken,
      "X-ResonantOS-Capability-Bootstrap-Token": bootstrapToken
    },
    body: JSON.stringify({ capabilities: ["addon-runtime-control"] })
  });

  const data = await r.json();
  const capToken = data?.capabilityTokens?.["addon-runtime-control"];

  return { bridgeToken, capToken };
}

async function apiRequest(route, options, tokens) {
  const headers = {
    "Content-Type": "application/json",
    "X-ResonantOS-Bridge-Token": tokens.bridgeToken
  };

  if (tokens.capToken) {
    headers["X-ResonantOS-Bridge-Capability-Token"] = tokens.capToken;
  }

  const r = await fetch(`${BRIDGE_URL}${route}`, {
    method: options?.method || "GET",
    headers,
    body: options?.body ? JSON.stringify(options.body) : undefined
  });

  return r.json();
}

// ========== TEST STARTS HERE ==========

console.log("\n=== FULL TERMINAL LAUNCH E2E TEST ===\n");

let spawnedBridge = null;
let chrome = null;
let browser = null;
let page = null;

try {
  // 1. Clear user data and start fresh bridge
  console.log("1. Starting fresh bridge...");
  const userRootPath = path.join(os.homedir(), "ResonantOS_User");
  if (fs.existsSync(userRootPath)) {
    fs.rmSync(userRootPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  if (await bridgeIsHealthy()) {
    const bridgePid = parseInt(fs.readFileSync("/tmp/ros-bridge.pid", "utf-8").trim(), 10);
    if (bridgePid) process.kill(bridgePid, "SIGTERM");
    await sleep(1000);
  }

  const log = fs.openSync("/tmp/ros-launch-e2e-bridge.log", "w");
  spawnedBridge = spawn(NODE, [BRIDGE_ENTRY, `--bridge-port=${BRIDGE_PORT}`], {
    stdio: ["ignore", log, log],
  });

  for (let i = 0; i < 60; i += 1) {
    if (await bridgeIsHealthy()) break;
    await sleep(500);
  }
  if (!(await bridgeIsHealthy())) throw new Error("Bridge did not start");
  pass("Bridge started");

  // 2. Launch Chrome with extension
  console.log("\n2. Launching Chrome...");
  const debugPort = await freeLoopbackPort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ros-launch-e2e-"));

  chrome = spawn(CHROME, [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank"
  ], { stdio: "ignore" });

  let ver = null;
  for (let i = 0; i < 60; i += 1) {
    await sleep(500);
    try {
      ver = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
      break;
    } catch {}
  }
  if (!ver) throw new Error("Chrome CDP never came up");

  browser = new CdpClient(ver.webSocketDebuggerUrl, { timeoutMs: 20000 });
  await browser.connect();
  pass("Chrome launched");

  // 3. Load extension
  console.log("\n3. Loading extension...");
  const loaded = await browser.send("Extensions.loadUnpacked", { path: EXT_DIR });
  if (loaded?.id !== EXT_ID) throw new Error(`Unexpected extension ID: ${loaded?.id}`);
  pass(`Extension loaded: ${EXT_ID}`);

  // 4. Open main-workspace
  console.log("\n4. Opening main-workspace...");
  await browser.send("Target.createTarget", {
    url: `chrome-extension://${EXT_ID}/src/main-workspace.html`
  });

  const listTargets = async () => await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();

  for (let i = 0; i < 40; i += 1) {
    const t = (await listTargets()).find(
      x => x.type === "page" && x.url.includes("main-workspace") && x.webSocketDebuggerUrl
    );
    if (t) {
      page = new CdpClient(t.webSocketDebuggerUrl, { timeoutMs: 20000 });
      await page.connect();
      break;
    }
    await sleep(300);
  }
  if (!page) throw new Error("main-workspace page never appeared");
  pass("main-workspace opened");

  // 5. Wait for bootstrap to connect
  console.log("\n5. Waiting for bootstrap connection...");
  await page.send("Runtime.enable");

  let connected = false;
  for (let i = 0; i < 16; i += 1) {
    const r = await evaluate(
      page,
      `new Promise((resolve) => {
        try { chrome.runtime.sendMessage({ type: "bootstrap:get-status", channel: "resonantos.browser_first" }, (resp) => resolve(resp?.snapshot?.status ?? null)); }
        catch (e) { resolve(null); }
      })`
    ).catch(() => ({ result: { value: null } }));
    if (r?.result?.value === "connected") {
      connected = true;
      break;
    }
    await sleep(1000);
  }
  if (!connected) throw new Error("Bootstrap never connected");
  pass("Bootstrap connected");

  // 6. Click Terminals rail entry
  console.log("\n6. Navigating to Terminals workspace...");
  await evaluate(page, `document.querySelector('[data-workspace="terminals"]')?.click()`);
  await sleep(3000);
  pass("Terminals workspace opened");

  // 7. Get tokens
  console.log("\n7. Getting API tokens...");
  const tokens = await getTokens();
  if (!tokens || !tokens.capToken) throw new Error("Could not get capability token");
  pass("API tokens obtained");

  // 8. Enable Ghostty
  console.log("\n8. Enabling Ghostty...");
  const registry = await apiRequest("/addons/registry", {}, tokens);
  const revision = registry?.state?.revision;

  const enableResult = await apiRequest("/addons/enabled", {
    method: "POST",
    body: {
      addonId: "addon.resonant-terminal-ghostty",
      enabled: true,
      expectedRevision: revision
    }
  }, tokens);

  if (!enableResult?.ok) {
    throw new Error(`Failed to enable Ghostty: ${enableResult?.error}`);
  }
  pass("Ghostty enabled");

  // 9. Grant terminal-host capability
  console.log("\n9. Granting terminal-host capability...");
  const registry2 = await apiRequest("/addons/registry", {}, tokens);
  const revision2 = registry2?.state?.revision;

  const grantResult = await apiRequest("/addons/grants", {
    method: "POST",
    body: {
      addonId: "addon.resonant-terminal-ghostty",
      grants: [{
        capability: "terminal-host",
        granted: true,
        scope: "system",
        revocationBehavior: "degrade"
      }],
      consent: true,
      expectedRevision: revision2
    }
  }, tokens);

  if (!grantResult?.ok) {
    throw new Error(`Failed to grant: ${grantResult?.error}`);
  }
  pass("Capability granted");

  // 10. Write prompt
  console.log("\n10. Writing prompt...");
  const promptResult = await apiRequest("/terminal-host/prompt", {
    method: "POST",
    body: { text: "You are a helpful AI assistant in the ResonantOS terminal." }
  }, tokens);

  if (!promptResult?.ok || !promptResult?.valid) {
    throw new Error(`Failed to write prompt: ${promptResult?.error}`);
  }
  pass(`Prompt written: ${promptResult.promptPath}`);

  // 11. Launch terminal
  console.log("\n11. Launching Ghostty terminal...");
  const launchResult = await apiRequest("/terminal-host/launch", {
    method: "POST",
    body: {
      agentId: "pi",
      terminalAddonId: "addon.resonant-terminal-ghostty",
      promptPath: promptResult.promptPath
    }
  }, tokens);

  if (!launchResult?.ok) {
    throw new Error(`Launch failed: ${launchResult?.error}`);
  }
  pass(`Launch accepted: ${launchResult.launchId}`);
  pass(`Executable: ${launchResult.executablePath}`);

  // 12. Wait for terminal to connect
  console.log("\n12. Waiting for terminal to connect...");
  await sleep(5000);

  const status = await apiRequest("/terminal-host/status", {}, tokens);
  if (!status?.ok) throw new Error("Could not get terminal status");

  const ghosttySurface = status.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");

  if (ghosttySurface?.connected) {
    pass("✅ GHOSTTY IS CONNECTED");
  } else {
    fail("Ghostty is NOT connected");
  }

  if (status.driveId === "ghostty") {
    pass("Drive ID: ghostty");
  } else {
    fail(`Drive ID: ${status.driveId} (expected 'ghostty')`);
  }

  if (status.launches?.length > 0) {
    pass(`${status.launches.length} launch(es) recorded`);
  } else {
    fail("No launches recorded");
  }

  // 13. Verify Ghostty process is running
  console.log("\n13. Verifying Ghostty process...");
  const psResult = await new Promise((resolve) => {
    const proc = spawn("ps", ["aux"]);
    let output = "";
    proc.stdout.on("data", (data) => { output += data; });
    proc.on("close", () => resolve(output));
  });

  const ghosttyProcesses = psResult.split("\n").filter(
    line => line.toLowerCase().includes("ghostty") && !line.includes("grep")
  );

  if (ghosttyProcesses.length > 0) {
    pass(`Found ${ghosttyProcesses.length} Ghostty process(es)`);
  } else {
    fail("No Ghostty processes found");
  }

  // 14. Test iTerm2 (singleton switch)
  console.log("\n14. Testing iTerm2 (singleton pattern)...");

  // Enable iTerm2
  const registry3 = await apiRequest("/addons/registry", {}, tokens);
  const enableIterm2 = await apiRequest("/addons/enabled", {
    method: "POST",
    body: {
      addonId: "addon.resonant-terminal-iterm2",
      enabled: true,
      expectedRevision: registry3.state.revision
    }
  }, tokens);

  if (!enableIterm2?.ok) {
    fail(`Failed to enable iTerm2: ${enableIterm2?.error}`);
  } else {
    pass("iTerm2 enabled");

    // Grant iTerm2
    const registry4 = await apiRequest("/addons/registry", {}, tokens);
    const grantIterm2 = await apiRequest("/addons/grants", {
      method: "POST",
      body: {
        addonId: "addon.resonant-terminal-iterm2",
        grants: [{
          capability: "terminal-host",
          granted: true,
          scope: "system",
          revocationBehavior: "degrade"
        }],
        consent: true,
        expectedRevision: registry4.state.revision
      }
    }, tokens);

    if (!grantIterm2?.ok) {
      fail(`Failed to grant iTerm2: ${grantIterm2?.error}`);
    } else {
      pass("iTerm2 capability granted");

      // Launch iTerm2
      const launchIterm2 = await apiRequest("/terminal-host/launch", {
        method: "POST",
        body: {
          agentId: "pi",
          terminalAddonId: "addon.resonant-terminal-iterm2",
          promptPath: promptResult.promptPath
        }
      }, tokens);

      if (!launchIterm2?.ok) {
        fail(`iTerm2 launch failed: ${launchIterm2?.error}`);
      } else {
        pass("iTerm2 launched");

        // Wait and check if Ghostty disconnected (singleton)
        await sleep(3000);
        const status2 = await apiRequest("/terminal-host/status", {}, tokens);

        const ghostty2 = status2.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");
        const iterm2Surface = status2.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-iterm2");

        if (!ghostty2?.connected) {
          pass("Ghostty disconnected (singleton pattern works)");
        } else {
          fail("Ghostty still connected (singleton pattern broken)");
        }

        if (iterm2Surface?.connected) {
          pass("✅ ITERM2 IS CONNECTED");
        } else {
          fail("iTerm2 is NOT connected");
        }
      }
    }
  }

  // Summary
  console.log("\n" + "=".repeat(60));
  if (failures === 0) {
    console.log("✅ ALL TESTS PASSED - TERMINALS LAUNCH AND CONNECT!");
  } else {
    console.log(`❌ ${failures} TEST(S) FAILED`);
  }

} catch (error) {
  console.error("\n❌ TEST ERROR:", error.message);
  console.error(error.stack);
  failures = 999;
} finally {
  // Cleanup
  try { browser?.close(); } catch {}
  try { chrome?.kill(); } catch {}
  try { spawnedBridge?.kill(); } catch {}
}

process.exit(failures === 0 ? 0 : 1);
