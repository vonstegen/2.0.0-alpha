#!/usr/bin/env node
// Check what command is being generated for the terminal

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "..", "..");
const BRIDGE_PORT = 47773;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readBridgeConfig() {
  const configPath = path.join(
    REPO_ROOT,
    "browser-first",
    "resonantos-side-panel-extension",
    "src",
    "bridge-config.generated.js",
  );
  if (!existsSync(configPath)) return null;

  const content = readFileSync(configPath, "utf8");
  const match = content.match(
    /globalThis\.__RESONANTOS_BRIDGE_CONFIG__\s*=\s*Object\.freeze\((\{.+\})\);?/,
  );
  if (!match) return null;

  return JSON.parse(match[1]);
}

async function bridgeRequest(route, options = {}) {
  const config = readBridgeConfig();
  if (!config) throw new Error("Bridge config not found");

  const capsNeeded = {
    "GET /providers/status": "provider-diagnostics-read",
    "POST /providers/credentials": "provider-credential-write",
    "GET /terminal-host/status": "addon-runtime-control",
    "GET /addons/registry": "addon-runtime-read",
    "POST /addons/enabled": "addon-runtime-control",
    "POST /addons/grants": "addon-runtime-control",
    "POST /terminal-host/prompt": "addon-runtime-control",
    "POST /terminal-host/launch": "addon-runtime-control",
    "POST /terminal-host/connection-script": "addon-runtime-read",
  };

  const cap = capsNeeded[`${options.method || "GET"} ${route}`];

  const capResponse = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": config.bridgeToken,
      "X-ResonantOS-Capability-Bootstrap-Token": config.capabilityBootstrapToken,
    },
    body: JSON.stringify({
      capabilities: cap ? [cap] : [],
    }),
  });

  const capData = await capResponse.json();
  const capToken = capData.capabilityTokens?.[cap] || "";

  return fetch(`${BRIDGE_URL}${route}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": config.bridgeToken,
      ...(capToken ? { "X-ResonantOS-Bridge-Capability-Token": capToken } : {}),
      ...(options.headers || {}),
    },
  });
}

async function main() {
  console.log("=== Checking Terminal Command Generation ===\n");

  // Check if bridge is running
  console.log("Checking bridge health...");
  let bridgeHealthy = false;
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    bridgeHealthy = r.status === 200 && (await r.json())?.ok === true;
  } catch {}

  if (!bridgeHealthy) {
    console.error("Bridge is not running. Please start it first.");
    process.exit(1);
  }
  console.log("Bridge is healthy\n");

  // Save MiniMax credential
  console.log("--- Saving MiniMax Credential ---");
  const testCredential = `sk-test-minimax-${Date.now()}`;

  const credResponse = await bridgeRequest("/providers/credentials", {
    method: "POST",
    body: JSON.stringify({
      providerId: "shared-minimax",
      credential: testCredential,
    }),
  });

  if (!credResponse.ok) {
    console.error("Failed to save credential:", await credResponse.text());
    process.exit(1);
  }

  const credData = await credResponse.json();
  console.log("Credential saved:", credData.configured);

  // Get connection script
  console.log("\n--- Getting Connection Script ---");

  const scriptResponse = await bridgeRequest("/terminal-host/connection-script", {
    method: "POST",
    body: JSON.stringify({
      terminalAddonId: "addon.resonant-terminal-ghostty",
      providerProfileId: "shared-minimax",
    }),
  });

  if (!scriptResponse.ok) {
    console.error("Failed to get connection script:", await scriptResponse.text());
    process.exit(1);
  }

  const scriptData = await scriptResponse.json();
  console.log("\nConnection script response:");
  console.log(JSON.stringify(scriptData, null, 2));

  if (!scriptData.ok) {
    console.error("Connection script request failed:", scriptData);
    process.exit(1);
  }

  const connectionScript = scriptData.command;

  if (!connectionScript) {
    console.error("No command in response");
    process.exit(1);
  }

  console.log("\nConnection script:");
  console.log("---");
  console.log(connectionScript);
  console.log("---\n");

  // Parse the script to see what it's doing
  console.log("--- Analyzing Script ---");

  // Check if it references the token file
  if (connectionScript.includes("--token-file")) {
    console.log("✓ Script references token file");
    const tokenFileMatch = connectionScript.match(/--token-file\s+(\S+)/);
    if (tokenFileMatch) {
      console.log(`  Token file: ${tokenFileMatch[1]}`);
    }
  } else {
    console.log("⚠ Script does NOT reference token file");
  }

  // Check if it references provider-profile-id
  if (connectionScript.includes("--provider-profile-id")) {
    console.log("✓ Script references provider-profile-id");
    const profileMatch = connectionScript.match(/--provider-profile-id\s+(\S+)/);
    if (profileMatch) {
      console.log(`  Provider profile: ${profileMatch[1]}`);
    }
  } else {
    console.log("⚠ Script does NOT reference provider-profile-id");
  }

  // Check if it references MiniMax
  if (connectionScript.includes("minimax") || connectionScript.includes("MINIMAX")) {
    console.log("✓ Script references MiniMax");
  } else {
    console.log("⚠ Script does NOT reference MiniMax");
  }

  // Check if it's using eval
  if (connectionScript.includes("eval")) {
    console.log("✓ Script uses eval to source environment");
  }

  // Check the actual command structure
  console.log("\n--- Command Structure ---");

  // The script should look like:
  // eval "$(node /path/to/ros-session attach --session-id ... --token-file ... --provider-profile-id shared-minimax)"

  const evalMatch = connectionScript.match(/eval\s+"?\$\(node\s+(\S+)\s+attach/);
  if (evalMatch) {
    console.log(`ROS session path: ${evalMatch[1]}`);
  }

  // Extract all arguments
  const argsMatch = connectionScript.match(/attach\s+(.+)?\)/);
  if (argsMatch) {
    console.log(`Arguments: ${argsMatch[1]}`);
  }

  console.log("\n=== Summary ===");
  console.log("The connection script should:");
  console.log("1. Call ros-session attach with --provider-profile-id shared-minimax");
  console.log("2. The attach route will resolve the credential");
  console.log("3. The credential will be exported as MINIMAX_API_KEY");
  console.log("4. The pi command will use MINIMAX_API_KEY for authentication");

  console.log("\nIf you're seeing connection errors, verify:");
  console.log("1. The MiniMax API key is valid");
  console.log("2. Run `echo $MINIMAX_API_KEY` in the terminal to check injection");
  console.log("3. Check if pi is using the environment variable");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
