// Comprehensive E2E test for terminal add-ons - drives the full workflow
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
const CHROME =
  process.env.RESONANTOS_LIVE_CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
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

async function getBridgeToken() {
  const configPath = path.join(EXT_DIR, "src", "bridge-config.generated.js");
  if (!fs.existsSync(configPath)) return null;
  const content = fs.readFileSync(configPath, "utf-8");
  const match = content.match(/"bridgeToken":"([^"]+)"/);
  return match ? match[1] : null;
}

async function getCapabilityToken() {
  const configPath = path.join(EXT_DIR, "src", "bridge-config.generated.js");
  if (!fs.existsSync(configPath)) return null;

  const content = fs.readFileSync(configPath, "utf-8");
  const bridgeTokenMatch = content.match(/"bridgeToken":"([^"]+)"/);
  const bootstrapTokenMatch = content.match(/"capabilityBootstrapToken":"([^"]+)"/);

  if (!bridgeTokenMatch || !bootstrapTokenMatch) return null;

  const bridgeToken = bridgeTokenMatch[1];
  const bootstrapToken = bootstrapTokenMatch[1];

  const response = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": bridgeToken,
      "X-ResonantOS-Capability-Bootstrap-Token": bootstrapToken,
    },
    body: JSON.stringify({ capabilities: ["addon-runtime-control"] }),
  });

  if (!response.ok) return null;
  const data = await response.json();
  return data?.capabilityTokens?.["addon-runtime-control"] || null;
}

async function apiRequest(route, options = {}) {
  const token = await getBridgeToken();
  const capToken = await getCapabilityToken();

  const headers = {
    "Content-Type": "application/json",
    "X-ResonantOS-Bridge-Token": token,
  };

  if (capToken) {
    headers["X-ResonantOS-Bridge-Capability-Token"] = capToken;
  }

  const response = await fetch(`${BRIDGE_URL}${route}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  return response.json();
}

// Test 1: Start bridge
console.log("\n=== Test 1: Start Bridge ===");
let spawnedBridge = null;
{
  const userRootPath = path.join(os.homedir(), "ResonantOS_User");
  if (fs.existsSync(userRootPath)) {
    console.log("Clearing existing user data...");
    fs.rmSync(userRootPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }

  if (await bridgeIsHealthy()) {
    console.log("Killing existing bridge...");
    const bridgePid = parseInt(fs.readFileSync("/tmp/ros-bridge.pid", "utf-8").trim(), 10);
    if (bridgePid) process.kill(bridgePid, "SIGTERM");
    await sleep(1000);
  }

  if (!(await bridgeIsHealthy())) {
    console.log("Spawning bridge...");
    const log = fs.openSync("/tmp/ros-terminals-full-e2e-bridge.log", "w");
    spawnedBridge = spawn(NODE, [BRIDGE_ENTRY, `--bridge-port=${BRIDGE_PORT}`], {
      stdio: ["ignore", log, log],
    });
    for (let i = 0; i < 60; i += 1) {
      if (await bridgeIsHealthy()) break;
      await sleep(500);
    }
    if (!(await bridgeIsHealthy())) fail("Bridge did not become healthy");
    else pass("Bridge started and healthy");
  }
}

// Test 2: Get tokens
console.log("\n=== Test 2: Authentication ===");
const bridgeToken = await getBridgeToken();
if (!bridgeToken) {
  fail("Could not get bridge token");
} else {
  pass(`Bridge token: ${bridgeToken.slice(0, 8)}...`);
}

const capToken = await getCapabilityToken();
if (!capToken) {
  fail("Could not get capability token");
} else {
  pass(`Capability token: ${capToken.slice(0, 8)}...`);
}

// Test 3: Check registry state
console.log("\n=== Test 3: Registry State ===");
const registry = await apiRequest("/addons/registry");
if (!registry?.state?.installations) {
  fail("Could not read registry");
} else {
  const ghostty = registry.state.installations["addon.resonant-terminal-ghostty"];
  const iterm2 = registry.state.installations["addon.resonant-terminal-iterm2"];

  if (!ghostty) fail("Ghostty not in registry");
  else
    pass(`Ghostty: enabled=${ghostty.enabled}, granted=${ghostty.grants?.[0]?.granted || false}`);

  if (!iterm2) fail("iTerm2 not in registry");
  else pass(`iTerm2: enabled=${iterm2.enabled}, granted=${iterm2.grants?.[0]?.granted || false}`);

  pass(`Registry revision: ${registry.state.revision}`);
}

// Test 4: Enable Ghostty
console.log("\n=== Test 4: Enable Ghostty ===");
{
  const registry = await apiRequest("/addons/registry");
  const revision = registry?.state?.revision;

  const result = await apiRequest("/addons/enabled", {
    method: "POST",
    body: { addonId: "addon.resonant-terminal-ghostty", enabled: true, expectedRevision: revision },
  });

  if (!result?.ok) {
    fail(`Failed to enable Ghostty: ${result?.error || "unknown error"}`);
  } else {
    pass("Ghostty enabled");
  }
}

// Test 5: Grant terminal-host capability
console.log("\n=== Test 5: Grant Capability ===");
{
  const registry = await apiRequest("/addons/registry");
  const revision = registry?.state?.revision;

  const result = await apiRequest("/addons/grants", {
    method: "POST",
    body: {
      addonId: "addon.resonant-terminal-ghostty",
      grants: [
        {
          capability: "terminal-host",
          granted: true,
          scope: "system",
          revocationBehavior: "degrade",
        },
      ],
      consent: true,
      expectedRevision: revision,
    },
  });

  if (!result?.ok) {
    fail(`Failed to grant capability: ${result?.error || "unknown error"}`);
  } else {
    pass("Terminal-host capability granted");
  }
}

// Test 6: Write prompt file
console.log("\n=== Test 6: Write Prompt ===");
{
  const result = await apiRequest("/terminal-host/prompt", {
    method: "POST",
    body: { text: "You are a helpful AI assistant in the ResonantOS terminal." },
  });

  if (!result?.ok || !result?.valid) {
    fail(`Failed to write prompt: ${result?.error || "invalid"}`);
  } else {
    pass(`Prompt written to: ${result.promptPath}`);
  }
}

// Test 7: Check terminal status
console.log("\n=== Test 7: Terminal Status ===");
{
  const status = await apiRequest("/terminal-host/status");
  if (!status?.ok) {
    fail("Could not get terminal status");
  } else {
    pass(`Bridge connected: ${status.connected}`);
    pass(`Drive ID: ${status.driveId || "none"}`);

    const ghostty = status.surfaces?.find((s) => s.adapterId === "addon.resonant-terminal-ghostty");
    if (!ghostty) {
      fail("Ghostty surface not found");
    } else {
      pass(`Ghostty: compatible=${ghostty.compatible}, connected=${ghostty.connected}`);
    }
  }
}

// Test 8: Launch terminal
console.log("\n=== Test 8: Launch Terminal ===");
{
  const promptPath = (await apiRequest("/terminal-host/prompt-path"))?.promptPath;

  if (!promptPath) {
    fail("Could not get prompt path");
  } else {
    const result = await apiRequest("/terminal-host/launch", {
      method: "POST",
      body: {
        agentId: "pi",
        terminalAddonId: "addon.resonant-terminal-ghostty",
        promptPath: promptPath,
      },
    });

    if (!result?.ok) {
      fail(`Failed to launch terminal: ${result?.error || "unknown error"}`);
    } else {
      pass(`Launch ID: ${result.launchId}`);
      pass(`Executable: ${result.executablePath}`);
      pass(`Launch accepted: ${result.launchAccepted}`);
    }
  }
}

// Test 9: Verify terminal opened
console.log("\n=== Test 9: Verify Terminal ===");
await sleep(2000);
{
  const status = await apiRequest("/terminal-host/status");

  if (!status?.ok) {
    fail("Could not check terminal status");
  } else {
    const ghostty = status.surfaces?.find((s) => s.adapterId === "addon.resonant-terminal-ghostty");

    if (ghostty?.connected) {
      pass("✅ Ghostty is CONNECTED");
    } else {
      fail("Ghostty is NOT connected (expected connected after launch)");
    }

    if (status.driveId === "ghostty") {
      pass("Drive ID is 'ghostty'");
    } else {
      fail(`Drive ID is '${status.driveId}' (expected 'ghostty')`);
    }

    if (status.launches?.length > 0) {
      pass(`${status.launches.length} launch(es) recorded`);
    } else {
      fail("No launches recorded");
    }
  }
}

// Test 10: Check process
console.log("\n=== Test 10: Check Process ===");
{
  const result = await new Promise((resolve) => {
    const proc = spawn("ps", ["aux"]);
    let output = "";
    proc.stdout.on("data", (data) => {
      output += data;
    });
    proc.on("close", () => resolve(output));
  });

  const ghosttyProcesses = result
    .split("\n")
    .filter((line) => line.toLowerCase().includes("ghostty") && !line.includes("grep"));

  if (ghosttyProcesses.length > 0) {
    pass(`Found ${ghosttyProcesses.length} Ghostty process(es)`);
    ghosttyProcesses.slice(0, 2).forEach((line) => {
      pass(`  ${line.trim().slice(0, 100)}`);
    });
  } else {
    fail("No Ghostty processes found");
  }
}

// Cleanup
console.log("\n=== Cleanup ===");
if (spawnedBridge) {
  spawnedBridge.kill();
  pass("Bridge stopped");
}

console.log("\n" + (failures === 0 ? "✅ ALL TESTS PASSED" : `❌ ${failures} TEST(S) FAILED`));
process.exit(failures === 0 ? 0 : 1);
