#!/usr/bin/env node

// Simple direct test of terminal add-ons E2E flow
// Tests: enable → grant → write prompt → launch → verify connection

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BRIDGE_PORT = 47773;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

console.log("=== Terminal Add-ons E2E Test ===\n");

// Helper
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function healthCheck() {
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    return (await r.json())?.ok === true;
  } catch {
    return false;
  }
}

async function readConfig() {
  const configPath = path.join(
    process.env.HOME,
    "Developer/Projects/resonant-os/2.0.0-alpha/browser-first/resonantos-side-panel-extension/src/bridge-config.generated.js"
  );

  if (!fs.existsSync(configPath)) {
    throw new Error("Bridge config not found - is bridge running?");
  }

  const content = fs.readFileSync(configPath, "utf-8");
  const bridgeToken = content.match(/"bridgeToken":"([^"]+)"/)?.[1];
  const bootstrapToken = content.match(/"capabilityBootstrapToken":"([^"]+)"/)?.[1];

  if (!bridgeToken || !bootstrapToken) {
    throw new Error("Could not parse tokens from config");
  }

  return { bridgeToken, bootstrapToken };
}

async function getCapabilityToken(bridgeToken, bootstrapToken) {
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
  return data?.capabilityTokens?.["addon-runtime-control"];
}

async function apiRequest(route, options, bridgeToken, capToken) {
  const headers = {
    "Content-Type": "application/json",
    "X-ResonantOS-Bridge-Token": bridgeToken
  };

  if (capToken) {
    headers["X-ResonantOS-Bridge-Capability-Token"] = capToken;
  }

  const r = await fetch(`${BRIDGE_URL}${route}`, {
    method: options?.method || "GET",
    headers,
    body: options?.body ? JSON.stringify(options.body) : undefined
  });

  return r.json();
}

// Test execution
let passed = 0;
let failed = 0;

function pass(msg) {
  console.log("✓", msg);
  passed++;
}

function fail(msg) {
  console.log("✗", msg);
  failed++;
}

try {
  // 1. Check bridge health
  console.log("1. Checking bridge health...");
  if (!(await healthCheck())) {
    throw new Error("Bridge not healthy - start with: node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773");
  }
  pass("Bridge is healthy");

  // 2. Read config
  console.log("\n2. Reading bridge config...");
  const { bridgeToken, bootstrapToken } = await readConfig();
  pass(`Bridge token: ${bridgeToken.slice(0, 8)}...`);
  pass(`Bootstrap token: ${bootstrapToken.slice(0, 8)}...`);

  // 3. Get capability token
  console.log("\n3. Getting capability token...");
  const capToken = await getCapabilityToken(bridgeToken, bootstrapToken);
  if (!capToken) throw new Error("Could not get capability token");
  pass(`Capability token: ${capToken.slice(0, 8)}...`);

  // 4. Check registry
  console.log("\n4. Checking registry state...");
  const registry = await apiRequest("/addons/registry", {}, bridgeToken, capToken);
  if (!registry?.state?.installations) {
    throw new Error("Could not read registry");
  }
  pass("Registry accessible");

  const ghostty = registry.state.installations["addon.resonant-terminal-ghostty"];
  const iterm2 = registry.state.installations["addon.resonant-terminal-iterm2"];

  pass(`Ghostty: enabled=${ghostty?.enabled || false}, granted=${ghostty?.grants?.[0]?.granted || false}`);
  pass(`iTerm2: enabled=${iterm2?.enabled || false}, granted=${iterm2?.grants?.[0]?.granted || false}`);
  pass(`Revision: ${registry.state.revision}`);

  // 5. Enable Ghostty if needed
  if (!ghostty?.enabled) {
    console.log("\n5. Enabling Ghostty...");
    const result = await apiRequest("/addons/enabled", {
      method: "POST",
      body: {
        addonId: "addon.resonant-terminal-ghostty",
        enabled: true,
        expectedRevision: registry.state.revision
      }
    }, bridgeToken, capToken);

    if (!result?.ok) {
      throw new Error(`Failed to enable: ${result?.error || "unknown"}`);
    }
    pass("Ghostty enabled");
  } else {
    console.log("\n5. Ghostty already enabled ✓");
    passed++;
  }

  // 6. Grant capability if needed
  const hasGrant = ghostty?.grants?.some(g => g.capability === "terminal-host" && g.granted);
  if (!hasGrant) {
    console.log("\n6. Granting terminal-host capability...");
    const updatedRegistry = await apiRequest("/addons/registry", {}, bridgeToken, capToken);
    const result = await apiRequest("/addons/grants", {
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
        expectedRevision: updatedRegistry.state.revision
      }
    }, bridgeToken, capToken);

    if (!result?.ok) {
      throw new Error(`Failed to grant: ${result?.error || "unknown"}`);
    }
    pass("Capability granted");
  } else {
    console.log("\n6. Capability already granted ✓");
    passed++;
  }

  // 7. Write prompt
  console.log("\n7. Writing prompt file...");
  const promptResult = await apiRequest("/terminal-host/prompt", {
    method: "POST",
    body: { text: "You are a helpful AI assistant in the ResonantOS terminal." }
  }, bridgeToken, capToken);

  if (!promptResult?.ok || !promptResult?.valid) {
    throw new Error(`Failed to write prompt: ${promptResult?.error || "invalid"}`);
  }
  pass(`Prompt written: ${promptResult.promptPath}`);

  // 8. Check terminal status
  console.log("\n8. Checking terminal status...");
  const status = await apiRequest("/terminal-host/status", {}, bridgeToken, capToken);
  if (!status?.ok) {
    throw new Error("Could not get terminal status");
  }
  pass(`Bridge connected: ${status.connected}`);
  pass(`Drive ID: ${status.driveId || "none"}`);

  const ghosttySurface = status.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");
  if (ghosttySurface) {
    pass(`Ghostty surface: compatible=${ghosttySurface.compatible}, connected=${ghosttySurface.connected}`);
  } else {
    pass("Ghostty surface not yet registered");
  }

  // 9. Launch terminal
  console.log("\n9. Launching Ghostty terminal...");
  const promptPath = (await apiRequest("/terminal-host/prompt-path", {}, bridgeToken, capToken))?.promptPath;

  if (!promptPath) {
    throw new Error("Could not get prompt path");
  }

  const launchResult = await apiRequest("/terminal-host/launch", {
    method: "POST",
    body: {
      agentId: "pi",
      terminalAddonId: "addon.resonant-terminal-ghostty",
      promptPath: promptPath
    }
  }, bridgeToken, capToken);

  if (!launchResult?.ok) {
    throw new Error(`Launch failed: ${launchResult?.error || "unknown"}`);
  }

  pass(`Launch ID: ${launchResult.launchId}`);
  pass(`Executable: ${launchResult.executablePath}`);
  pass(`Launch accepted: ${launchResult.launchAccepted}`);

  // 10. Verify connection
  console.log("\n10. Verifying terminal connection...");
  await sleep(3000);

  const finalStatus = await apiRequest("/terminal-host/status", {}, bridgeToken, capToken);
  if (!finalStatus?.ok) {
    throw new Error("Could not check final status");
  }

  const finalGhostty = finalStatus.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");

  if (finalGhostty?.connected) {
    pass("✅ Ghostty is CONNECTED");
  } else {
    fail("Ghostty is NOT connected (may need manual verification)");
  }

  if (finalStatus.driveId === "ghostty") {
    pass("Drive ID is 'ghostty'");
  } else {
    fail(`Drive ID is '${finalStatus.driveId}' (expected 'ghostty')`);
  }

  if (finalStatus.launches?.length > 0) {
    pass(`${finalStatus.launches.length} launch(es) recorded`);
  } else {
    fail("No launches recorded");
  }

  // Summary
  console.log("\n" + "=".repeat(50));
  console.log(`Results: ${passed} passed, ${failed} failed`);

  if (failed === 0) {
    console.log("\n✅ ALL TESTS PASSED - Terminal add-ons E2E flow works!");
    process.exit(0);
  } else {
    console.log("\n❌ Some tests failed - see above for details");
    process.exit(1);
  }

} catch (error) {
  console.error("\n❌ Test failed:", error.message);
  console.error("\nMake sure bridge is running:");
  console.error("  node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773");
  process.exit(1);
}
