#!/usr/bin/env node

// Minimal test - just launch the terminal

import fs from "node:fs";
import { spawn } from "node:child_process";

async function main() {
  console.log("=== MINIMAL TERMINAL LAUNCH TEST ===\n");

  // 1. Check bridge
  console.log("1. Checking bridge...");
  const health = await fetch("http://127.0.0.1:47773/healthz").then((r) => r.json());
  if (!health?.ok) {
    console.log("✗ Bridge not healthy");
    process.exit(1);
  }
  console.log("✓ Bridge healthy\n");

  // 2. Get tokens
  console.log("2. Getting tokens...");
  const configPath =
    process.env.HOME +
    "/Developer/Projects/resonant-os/2.0.0-alpha/browser-first/resonantos-side-panel-extension/src/bridge-config.generated.js";
  const content = fs.readFileSync(configPath, "utf-8");
  const bridgeToken = content.match(/"bridgeToken":"([^"]+)"/)[1];
  const bootstrapToken = content.match(/"capabilityBootstrapToken":"([^"]+)"/)[1];
  console.log("✓ Tokens loaded\n");

  // 3. Get capability token
  console.log("3. Getting capability token...");
  const capData = await fetch("http://127.0.0.1:47773/api/capability-tokens", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": bridgeToken,
      "X-ResonantOS-Capability-Bootstrap-Token": bootstrapToken,
    },
    body: JSON.stringify({ capabilities: ["addon-runtime-control"] }),
  }).then((r) => r.json());

  const capToken = capData?.capabilityTokens?.["addon-runtime-control"];
  if (!capToken) {
    console.log("✗ No capability token");
    process.exit(1);
  }
  console.log("✓ Capability token:", capToken.slice(0, 8) + "...\n");

  // Helper for API calls
  const api = async (route, body) => {
    const r = await fetch(`http://127.0.0.1:47773${route}`, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        "X-ResonantOS-Bridge-Token": bridgeToken,
        "X-ResonantOS-Bridge-Capability-Token": capToken,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json();
  };

  // 4. Check registry structure
  console.log("4. Checking registry...");
  const registry = await api("/addons/registry");
  console.log("Registry keys:", Object.keys(registry));
  console.log("State keys:", registry.state ? Object.keys(registry.state) : "no state");

  // Get revision
  const revision = registry?.state?.revision || registry?.revision || 0;
  console.log("Revision:", revision);

  const ghostty = registry?.state?.installations?.["addon.resonant-terminal-ghostty"];
  console.log(
    "Ghostty:",
    ghostty ? { enabled: ghostty.enabled, granted: ghostty.grants?.[0]?.granted } : "not found",
  );
  console.log();

  // 5. Enable Ghostty
  if (!ghostty?.enabled) {
    console.log("5. Enabling Ghostty...");
    const enableResult = await api("/addons/enabled", {
      addonId: "addon.resonant-terminal-ghostty",
      enabled: true,
      expectedRevision: revision,
    });
    console.log("Enable result:", enableResult);
    if (!enableResult?.ok) {
      console.log("✗ Failed to enable");
      process.exit(1);
    }
    console.log("✓ Ghostty enabled\n");
  } else {
    console.log("5. Ghostty already enabled ✓\n");
  }

  // 6. Grant capability
  const hasGrant = ghostty?.grants?.some((g) => g.capability === "terminal-host" && g.granted);
  if (!hasGrant) {
    console.log("6. Granting terminal-host...");
    const reg2 = await api("/addons/registry");
    const rev2 = reg2?.state?.revision || reg2?.revision || 0;

    const grantResult = await api("/addons/grants", {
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
      expectedRevision: rev2,
    });
    console.log("Grant result:", grantResult);
    if (!grantResult?.ok) {
      console.log("✗ Failed to grant");
      process.exit(1);
    }
    console.log("✓ Capability granted\n");
  } else {
    console.log("6. Capability already granted ✓\n");
  }

  // 7. Write prompt
  console.log("7. Writing prompt...");
  const promptResult = await api("/terminal-host/prompt", {
    text: "You are a helpful AI assistant in the ResonantOS terminal.",
  });
  console.log("Prompt result:", promptResult);
  if (!promptResult?.ok) {
    console.log("✗ Failed to write prompt");
    process.exit(1);
  }
  console.log("✓ Prompt written:", promptResult.promptPath, "\n");

  // 8. Launch terminal
  console.log("8. 🚀 LAUNCHING TERMINAL...");
  const launchResult = await api("/terminal-host/launch", {
    agentId: "pi",
    terminalAddonId: "addon.resonant-terminal-ghostty",
    promptPath: promptResult.promptPath,
  });
  console.log("Launch result:", launchResult);

  if (!launchResult?.ok) {
    console.log("✗ Launch failed");
    process.exit(1);
  }
  console.log("✅ LAUNCH ACCEPTED:", launchResult.launchId);
  console.log("  Executable:", launchResult.executablePath);
  console.log("  Accepted:", launchResult.launchAccepted, "\n");

  // 9. Wait and check
  console.log("9. Waiting for connection...");
  await new Promise((r) => setTimeout(r, 5000));

  const status = await api("/terminal-host/status");
  console.log("Status:", JSON.stringify(status, null, 2));

  const ghosttySurface = status?.surfaces?.find(
    (s) => s.adapterId === "addon.resonant-terminal-ghostty",
  );

  console.log("\n10. RESULTS:");
  if (ghosttySurface?.connected) {
    console.log("✅✅✅ GHOSTTY IS CONNECTED!");
  } else {
    console.log("✗ Ghostty NOT connected");
  }

  if (status?.driveId === "ghostty") {
    console.log("✓ Drive ID: ghostty");
  } else {
    console.log("✗ Drive ID:", status?.driveId);
  }

  // Check process
  const ps = spawn("ps", ["aux"]);
  let psOutput = "";
  ps.stdout.on("data", (data) => (psOutput += data));
  await new Promise((r) => ps.on("close", r));

  const ghosttyProcs = psOutput
    .split("\n")
    .filter((l) => l.toLowerCase().includes("ghostty") && !l.includes("grep"));
  if (ghosttyProcs.length > 0) {
    console.log("✅ Found", ghosttyProcs.length, "Ghostty process(es)");
  } else {
    console.log("✗ No Ghostty processes");
  }

  console.log("\n========================================");
  if (ghosttySurface?.connected && status?.driveId === "ghostty") {
    console.log("✅✅✅ SUCCESS - TERMINAL LAUNCHED AND CONNECTED!");
    process.exit(0);
  } else {
    console.log("❌ Test incomplete - see above for details");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("ERROR:", err);
  process.exit(1);
});
