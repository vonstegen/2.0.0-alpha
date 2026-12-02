#!/usr/bin/env node

// Direct API test - launches terminals via bridge API without browser
// This tests the ACTUAL terminal launch workflow

import fs from "node:fs";
import { spawn } from "node:child_process";

const BRIDGE_PORT = 47773;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

console.log("=== TERMINAL LAUNCH TEST (Direct API) ===\n");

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

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function healthCheck() {
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    return (await r.json())?.ok === true;
  } catch {
    return false;
  }
}

async function getTokens() {
  const configPath = process.env.HOME + "/Developer/Projects/resonant-os/2.0.0-alpha/browser-first/resonantos-side-panel-extension/src/bridge-config.generated.js";

  if (!fs.existsSync(configPath)) {
    return null;
  }

  const content = fs.readFileSync(configPath, "utf-8");
  const bridgeToken = content.match(/"bridgeToken":"([^"]+)"/)?.[1];
  const bootstrapToken = content.match(/"capabilityBootstrapToken":"([^"]+)"/)?.[1];

  if (!bridgeToken || !bootstrapToken) return null;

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

try {
  // 1. Check bridge
  console.log("1. Checking bridge...");
  if (!(await healthCheck())) {
    throw new Error("Bridge not running. Start with: node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773");
  }
  pass("Bridge is healthy");

  // 2. Get tokens
  console.log("\n2. Getting tokens...");
  const tokens = await getTokens();
  if (!tokens || !tokens.capToken) {
    throw new Error("Could not get capability token");
  }
  pass("Tokens obtained");

  // 3. Check registry
  console.log("\n3. Checking registry...");
  const registry = await apiRequest("/addons/registry", {}, tokens);
  if (!registry?.state?.installations) {
    throw new Error("Could not read registry");
  }
  pass("Registry accessible");

  const ghostty = registry.state.installations["addon.resonant-terminal-ghostty"];
  const iterm2 = registry.state.installations["addon.resonant-terminal-iterm2"];

  pass(`Ghostty: enabled=${ghostty?.enabled || false}, granted=${ghostty?.grants?.[0]?.granted || false}`);
  pass(`iTerm2: enabled=${iterm2?.enabled || false}, granted=${iterm2?.grants?.[0]?.granted || false}`);

  // 4. Enable Ghostty
  if (!ghostty?.enabled) {
    console.log("\n4. Enabling Ghostty...");
    const result = await apiRequest("/addons/enabled", {
      method: "POST",
      body: {
        addonId: "addon.resonant-terminal-ghostty",
        enabled: true,
        expectedRevision: registry.state.revision
      }
    }, tokens);

    if (!result?.ok) {
      throw new Error(`Failed to enable: ${result?.error}`);
    }
    pass("Ghostty enabled");
  } else {
    console.log("\n4. Ghostty already enabled ✓");
    passed++;
  }

  // 5. Grant capability
  const hasGrant = ghostty?.grants?.some(g => g.capability === "terminal-host" && g.granted);
  if (!hasGrant) {
    console.log("\n5. Granting terminal-host capability...");
    const reg2 = await apiRequest("/addons/registry", {}, tokens);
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
        expectedRevision: reg2.state.revision
      }
    }, tokens);

    if (!result?.ok) {
      throw new Error(`Failed to grant: ${result?.error}`);
    }
    pass("Capability granted");
  } else {
    console.log("\n5. Capability already granted ✓");
    passed++;
  }

  // 6. Write prompt
  console.log("\n6. Writing prompt...");
  const promptResult = await apiRequest("/terminal-host/prompt", {
    method: "POST",
    body: { text: "You are a helpful AI assistant in the ResonantOS terminal. Help me with my tasks." }
  }, tokens);

  if (!promptResult?.ok || !promptResult?.valid) {
    throw new Error(`Failed to write prompt: ${promptResult?.error}`);
  }
  pass(`Prompt written: ${promptResult.promptPath}`);

  // 7. Check status before launch
  console.log("\n7. Checking terminal status (before launch)...");
  const statusBefore = await apiRequest("/terminal-host/status", {}, tokens);
  if (!statusBefore?.ok) {
    throw new Error("Could not get status");
  }
  pass(`Bridge connected: ${statusBefore.connected}`);
  pass(`Drive ID: ${statusBefore.driveId || "none"}`);

  // 8. LAUNCH TERMINAL
  console.log("\n8. 🚀 LAUNCHING GHOSTTY TERMINAL...");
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

  pass(`✅ LAUNCH ACCEPTED: ${launchResult.launchId}`);
  pass(`Executable: ${launchResult.executablePath}`);
  pass(`Launch accepted: ${launchResult.launchAccepted}`);

  // 9. Wait for connection
  console.log("\n9. Waiting for terminal to connect...");
  await sleep(5000);

  const statusAfter = await apiRequest("/terminal-host/status", {}, tokens);
  if (!statusAfter?.ok) {
    throw new Error("Could not check status after launch");
  }

  const ghosttySurface = statusAfter.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");

  if (ghosttySurface?.connected) {
    pass("✅✅✅ GHOSTTY IS CONNECTED!");
  } else {
    fail("Ghostty is NOT connected after launch");
  }

  if (statusAfter.driveId === "ghostty") {
    pass("Drive ID: ghostty");
  } else {
    fail(`Drive ID: ${statusAfter.driveId} (expected 'ghostty')`);
  }

  if (statusAfter.launches?.length > 0) {
    pass(`${statusAfter.launches.length} launch(es) recorded`);
  } else {
    fail("No launches recorded");
  }

  // 10. Verify process
  console.log("\n10. Verifying Ghostty process...");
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
    pass(`✅ Found ${ghosttyProcesses.length} Ghostty process(es)`);
    ghosttyProcesses.slice(0, 2).forEach(line => {
      pass(`  ${line.trim().slice(0, 80)}`);
    });
  } else {
    fail("No Ghostty processes found");
  }

  // 11. Test iTerm2 (singleton)
  console.log("\n11. Testing iTerm2 (singleton pattern)...");

  // Enable iTerm2
  const reg3 = await apiRequest("/addons/registry", {}, tokens);
  const enableIterm2 = await apiRequest("/addons/enabled", {
    method: "POST",
    body: {
      addonId: "addon.resonant-terminal-iterm2",
      enabled: true,
      expectedRevision: reg3.state.revision
    }
  }, tokens);

  if (!enableIterm2?.ok) {
    fail(`Failed to enable iTerm2: ${enableIterm2?.error}`);
  } else {
    pass("iTerm2 enabled");

    // Grant iTerm2
    const reg4 = await apiRequest("/addons/registry", {}, tokens);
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
        expectedRevision: reg4.state.revision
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

        // Wait and check singleton
        await sleep(3000);
        const statusFinal = await apiRequest("/terminal-host/status", {}, tokens);

        const ghosttyFinal = statusFinal.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-ghostty");
        const iterm2Final = statusFinal.surfaces?.find(s => s.adapterId === "addon.resonant-terminal-iterm2");

        if (!ghosttyFinal?.connected) {
          pass("✅ Ghostty disconnected (singleton works)");
        } else {
          fail("Ghostty still connected (singleton broken)");
        }

        if (iterm2Final?.connected) {
          pass("✅✅✅ ITERM2 IS CONNECTED!");
        } else {
          fail("iTerm2 is NOT connected");
        }
      }
    }
  }

  // Summary
  console.log("\n" + "=".repeat(60));
  console.log(`Results: ${passed} passed, ${failed} failed`);

  if (failed === 0) {
    console.log("\n✅✅✅ ALL TESTS PASSED - TERMINALS LAUNCH AND CONNECT!");
    process.exit(0);
  } else {
    console.log("\n❌ Some tests failed");
    process.exit(1);
  }

} catch (error) {
  console.error("\n❌ TEST ERROR:", error.message);
  console.error("\nMake sure bridge is running:");
  console.error("  node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773");
  process.exit(1);
}
