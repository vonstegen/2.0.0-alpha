#!/usr/bin/env node

import fs from "node:fs";

const BRIDGE_URL = "http://127.0.0.1:47773";

console.log("=== DIRECT TERMINAL LAUNCH TEST ===\n");

// Get tokens from config
const configPath =
  process.env.HOME +
  "/Developer/Projects/resonant-os/2.0.0-alpha/browser-first/resonantos-side-panel-extension/src/bridge-config.generated.js";
const content = fs.readFileSync(configPath, "utf-8");
const bridgeToken = content.match(/"bridgeToken":"([^"]+)"/)[1];
const bootstrapToken = content.match(/"capabilityBootstrapToken":"([^"]+)"/)[1];

console.log("1. Getting capability tokens...");
const capRes = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-ResonantOS-Bridge-Token": bridgeToken,
    "X-ResonantOS-Capability-Bootstrap-Token": bootstrapToken,
  },
  body: JSON.stringify({ capabilities: ["addon-runtime-control", "addon-runtime-read"] }),
});

const capData = await capRes.json();
const controlToken = capData?.capabilityTokens?.["addon-runtime-control"];
const readToken = capData?.capabilityTokens?.["addon-runtime-read"];

if (!controlToken || !readToken) {
  console.log("✗ Failed to get capability tokens");
  process.exit(1);
}
console.log("✓ Capability tokens obtained\n");

// Helper function - uses control token by default
const api = async (route, body, token = controlToken) => {
  const res = await fetch(`${BRIDGE_URL}${route}`, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": bridgeToken,
      "X-ResonantOS-Bridge-Capability-Token": token,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
};

// Get current registry state
console.log("2. Reading registry state...");
const registry = await api("/addons/registry", null, readToken);
console.log("Registry response:", JSON.stringify(registry).slice(0, 200));

const revision = registry?.state?.revision ?? registry?.revision ?? 0;
console.log("Current revision:", revision, "\n");

// Enable Ghostty
console.log("3. Enabling Ghostty add-on...");
const enableRes = await api("/addons/enabled", {
  addonId: "addon.resonant-terminal-ghostty",
  enabled: true,
  expectedRevision: revision,
});

console.log("Enable response:", JSON.stringify(enableRes));
const newRevision = enableRes?.revision ?? revision + 1;
console.log("✓ Ghostty enabled (revision:", newRevision, ")\n");

// Grant terminal-host capability
console.log("4. Granting terminal-host capability...");
const grantRes = await api("/addons/grants", {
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
  expectedRevision: newRevision,
});

console.log("Grant response:", JSON.stringify(grantRes));
const finalRevision = grantRes?.revision ?? newRevision + 1;
console.log("✓ Capability granted (revision:", finalRevision, ")\n");

// Write prompt
console.log("5. Writing prompt...");
const promptRes = await api("/terminal-host/prompt", {
  text: "You are a helpful AI assistant in the ResonantOS terminal.",
});

if (!promptRes?.ok) {
  console.log("✗ Failed to write prompt:", promptRes);
  process.exit(1);
}
console.log("✓ Prompt written to:", promptRes.promptPath, "\n");

// Launch terminal
console.log("6. 🚀 LAUNCHING TERMINAL...");
const launchRes = await api("/terminal-host/launch", {
  agentId: "pi",
  terminalAddonId: "addon.resonant-terminal-ghostty",
  promptPath: promptRes.promptPath,
});

console.log("Launch response:", JSON.stringify(launchRes, null, 2));

if (!launchRes?.ok) {
  console.log("\n✗ Launch failed");
  process.exit(1);
}

console.log("\n✅ LAUNCH ACCEPTED!");
console.log("  Launch ID:", launchRes.launchId);
console.log("  Executable:", launchRes.executablePath);
console.log("  Accepted:", launchRes.launchAccepted);

// Wait and check status
console.log("\n7. Waiting for connection...");
await new Promise((r) => setTimeout(r, 5000));

const status = await api("/terminal-host/status");
console.log("\nStatus:", JSON.stringify(status, null, 2));

const ghostty = status?.surfaces?.find((s) => s.adapterId === "addon.resonant-terminal-ghostty");

console.log("\n=== RESULTS ===");
if (ghostty?.connected) {
  console.log("✅✅✅ GHOSTTY IS CONNECTED!");
} else {
  console.log("✗ Ghostty NOT connected");
}

if (status?.driveId === "ghostty") {
  console.log("✓ Drive ID: ghostty");
} else {
  console.log("✗ Drive ID:", status?.driveId || "none");
}

process.exit(ghostty?.connected ? 0 : 1);
