#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BRIDGE_PORT = 47773;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function checkBridge() {
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    return r.status === 200 && (await r.json())?.ok === true;
  } catch {
    return false;
  }
}

async function main() {
  // Read bridge config to get tokens
  const configPath = path.join(
    process.cwd(),
    "browser-first",
    "resonantos-side-panel-extension",
    "src",
    "bridge-config.generated.js",
  );

  if (!existsSync(configPath)) {
    console.error("Bridge config not found at:", configPath);
    console.error("Please start the bridge first");
    process.exit(1);
  }

  const configContent = readFileSync(configPath, "utf8");
  const configMatch = configContent.match(
    /globalThis\.__RESONANTOS_BRIDGE_CONFIG__\s*=\s*Object\.freeze\((\{.+\})\);?/,
  );
  if (!configMatch) {
    console.error("Could not parse bridge config");
    process.exit(1);
  }

  const config = JSON.parse(configMatch[1]);
  console.log("Bridge URL:", config.bridgeUrl);
  console.log("Bridge token:", config.bridgeToken ? "present" : "missing");
  console.log(
    "Capability bootstrap token:",
    config.capabilityBootstrapToken ? "present" : "missing",
  );

  // Check if bridge is running
  if (!(await checkBridge())) {
    console.error("\nBridge is not running. Please start it first:");
    console.error("  node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773");
    process.exit(1);
  }

  // Fetch provider status with proper authorization
  console.log("\nFetching provider status...");

  // First, get the capability tokens using the bootstrap token
  console.log("Requesting capability tokens...");
  const capResponse = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResonantOS-Bridge-Token": config.bridgeToken,
      "X-ResonantOS-Capability-Bootstrap-Token": config.capabilityBootstrapToken,
    },
    body: JSON.stringify({
      capabilities: ["provider-diagnostics-read"],
    }),
  });

  if (!capResponse.ok) {
    const capError = await capResponse.json();
    console.error("Failed to get capability tokens:", capResponse.status, capError);
    process.exit(1);
  }

  const capData = await capResponse.json();
  console.log("Capability tokens received:", Object.keys(capData.capabilityTokens || {}));

  const providerDiagnosticsToken = capData.capabilityTokens?.["provider-diagnostics-read"];
  if (!providerDiagnosticsToken) {
    console.error("No provider-diagnostics-read token in response");
    process.exit(1);
  }

  // Now fetch provider status with the capability token
  const r = await fetch(`${BRIDGE_URL}/providers/status`, {
    headers: {
      "X-ResonantOS-Bridge-Token": config.bridgeToken,
      "X-ResonantOS-Bridge-Capability-Token": providerDiagnosticsToken,
    },
  });
  const data = await r.json();

  if (!r.ok) {
    console.error("Request failed:", r.status, data);
    process.exit(1);
  }

  console.log("\n=== Full Response ===");
  console.log(JSON.stringify(data, null, 2));

  console.log("\n=== Providers ===");
  if (data.providers && Array.isArray(data.providers)) {
    console.log(`Total providers: ${data.providers.length}`);

    for (const provider of data.providers) {
      console.log(`\nProvider: ${provider.label || provider.id}`);
      console.log(`  id: ${provider.id}`);
      console.log(`  templateId: ${provider.templateId || "N/A"}`);
      console.log(`  providerType: ${provider.providerType || "N/A"}`);
      console.log(`  authType: ${provider.authType || "N/A"}`);
      console.log(`  configured: ${provider.configured}`);
      console.log(`  credentialPreview: ${provider.credentialPreview || "N/A"}`);

      if (provider.models && provider.models.length > 0) {
        console.log(`  models: ${provider.models.map((m) => m.model || m).join(", ")}`);
      }
    }
  }

  console.log("\n=== Vault Status ===");
  console.log(JSON.stringify(data.vault, null, 2));

  // Check if MiniMax API key is in environment
  console.log("\n=== Environment Check ===");
  console.log("MINIMAX_API_KEY set:", Boolean(process.env.MINIMAX_API_KEY));
  console.log(
    "RESONANTOS_PROVIDER_SECRETS_JSON set:",
    Boolean(process.env.RESONANTOS_PROVIDER_SECRETS_JSON),
  );

  // Check user secrets file
  const secretsPath = path.join(
    os.homedir(),
    "ResonantOS_User",
    "Secrets",
    "provider-secrets.json",
  );
  console.log(`\nSecrets file path: ${secretsPath}`);
  console.log(`Secrets file exists: ${existsSync(secretsPath)}`);

  if (existsSync(secretsPath)) {
    try {
      const secrets = JSON.parse(readFileSync(secretsPath, "utf8"));
      console.log("Secrets file keys:", Object.keys(secrets));
      console.log("shared-minimax configured:", Boolean(secrets["shared-minimax"]));
    } catch (e) {
      console.log("Error reading secrets file:", e.message);
    }
  }
}

main().catch(console.error);
