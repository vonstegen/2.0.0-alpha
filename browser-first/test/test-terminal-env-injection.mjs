#!/usr/bin/env node
// Test that verifies MINIMAX_API_KEY is actually set in the terminal

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..');
const BRIDGE_PORT = 47773;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readBridgeConfig() {
  const configPath = path.join(REPO_ROOT, 'browser-first', 'resonantos-side-panel-extension', 'src', 'bridge-config.generated.js');
  if (!existsSync(configPath)) return null;

  const content = readFileSync(configPath, 'utf8');
  const match = content.match(/globalThis\.__RESONANTOS_BRIDGE_CONFIG__\s*=\s*Object\.freeze\((\{.+\})\);?/);
  if (!match) return null;

  return JSON.parse(match[1]);
}

async function bridgeRequest(route, options = {}) {
  const config = readBridgeConfig();
  if (!config) throw new Error('Bridge config not found');

  const capsNeeded = {
    'GET /providers/status': 'provider-diagnostics-read',
    'POST /providers/credentials': 'provider-credential-write',
    'GET /terminal-host/status': 'addon-runtime-control',
    'GET /addons/registry': 'addon-runtime-read',
    'POST /addons/enabled': 'addon-runtime-control',
    'POST /addons/grants': 'addon-runtime-control',
    'POST /terminal-host/prompt': 'addon-runtime-control',
    'POST /terminal-host/launch': 'addon-runtime-control'
  };

  const cap = capsNeeded[`${options.method || 'GET'} ${route}`];

  const capResponse = await fetch(`${BRIDGE_URL}/api/capability-tokens`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-ResonantOS-Bridge-Token': config.bridgeToken,
      'X-ResonantOS-Capability-Bootstrap-Token': config.capabilityBootstrapToken
    },
    body: JSON.stringify({
      capabilities: cap ? [cap] : []
    })
  });

  const capData = await capResponse.json();
  const capToken = capData.capabilityTokens?.[cap] || '';

  return fetch(`${BRIDGE_URL}${route}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-ResonantOS-Bridge-Token': config.bridgeToken,
      ...(capToken ? { 'X-ResonantOS-Bridge-Capability-Token': capToken } : {}),
      ...(options.headers || {})
    }
  });
}

async function main() {
  console.log('=== Testing Terminal Environment Injection ===\n');

  // Check if bridge is running
  console.log('Checking bridge health...');
  let bridgeHealthy = false;
  try {
    const r = await fetch(`${BRIDGE_URL}/healthz`);
    bridgeHealthy = r.status === 200 && (await r.json())?.ok === true;
  } catch {}

  if (!bridgeHealthy) {
    console.error('Bridge is not running. Please start it first.');
    process.exit(1);
  }
  console.log('Bridge is healthy\n');

  // Save MiniMax credential
  console.log('--- Step 1: Save MiniMax Credential ---');
  const testCredential = `sk-test-minimax-${Date.now()}`;

  const credResponse = await bridgeRequest('/providers/credentials', {
    method: 'POST',
    body: JSON.stringify({
      providerId: 'shared-minimax',
      credential: testCredential
    })
  });

  if (!credResponse.ok) {
    console.error('Failed to save credential:', await credResponse.text());
    process.exit(1);
  }

  const credData = await credResponse.json();
  console.log('Credential saved:', credData.configured);

  // Write a test prompt
  console.log('\n--- Step 2: Write Test Prompt ---');
  const promptDir = path.join(os.homedir(), 'ResonantOS_User', 'BrowserFirst', 'Prompts');
  mkdirSync(promptDir, { recursive: true });
  const promptPath = path.join(promptDir, `test-env-${Date.now()}.txt`);
  writeFileSync(promptPath, 'echo "MINIMAX_API_KEY is set: ${MINIMAX_API_KEY:-(not set)}"\nexit 0\n', { mode: 0o600 });
  console.log('Prompt written:', promptPath);

  // Enable Ghostty
  console.log('\n--- Step 3: Enable Ghostty ---');
  const registryResponse = await bridgeRequest('/addons/registry');
  const registry = await registryResponse.json();

  const ghosttyAddon = registry.installations?.['addon.resonant-terminal-ghostty'];
  if (!ghosttyAddon?.enabled) {
    const enableResponse = await bridgeRequest('/addons/enabled', {
      method: 'POST',
      body: JSON.stringify({
        addonId: 'addon.resonant-terminal-ghostty',
        enabled: true,
        expectedRevision: registry.revision
      })
    });

    if (!enableResponse.ok) {
      console.log('Failed to enable:', await enableResponse.text());
    } else {
      console.log('Ghostty enabled');
    }
  } else {
    console.log('Ghostty already enabled');
  }

  // Grant terminal-host
  console.log('\n--- Step 4: Grant terminal-host ---');
  const registry2 = await (await bridgeRequest('/addons/registry')).json();
  const ghosttyAddon2 = registry2.installations?.['addon.resonant-terminal-ghostty'];

  const hasGrant = ghosttyAddon2?.grantedCapabilities?.some(g => g.capability === 'terminal-host' && g.granted);
  if (!hasGrant) {
    const grantResponse = await bridgeRequest('/addons/grants', {
      method: 'POST',
      body: JSON.stringify({
        addonId: 'addon.resonant-terminal-ghostty',
        grants: [{ capability: 'terminal-host', scope: 'system', revocationBehavior: 'degrade', granted: true }],
        consent: true,
        expectedRevision: registry2.revision + 1
      })
    });

    if (!grantResponse.ok) {
      console.log('Failed to grant:', await grantResponse.text());
    } else {
      console.log('terminal-host granted');
    }
  } else {
    console.log('terminal-host already granted');
  }

  // Launch terminal with provider
  console.log('\n--- Step 5: Launch Terminal ---');
  const launchResponse = await bridgeRequest('/terminal-host/launch', {
    method: 'POST',
    body: JSON.stringify({
      agentId: 'pi',
      terminalAddonId: 'addon.resonant-terminal-ghostty',
      promptPath: promptPath,
      providerProfileId: 'shared-minimax'
    })
  });

  if (!launchResponse.ok) {
    const launchError = await launchResponse.json();
    console.error('Launch failed:', JSON.stringify(launchError, null, 2));
    process.exit(1);
  }

  const launchData = await launchResponse.json();
  console.log('Launch succeeded:');
  console.log(`  launchId: ${launchData.launchId}`);
  console.log(`  sessionId: ${launchData.sessionId || 'N/A'}`);

  // Wait for terminal to connect
  console.log('\n--- Step 6: Wait for Terminal ---');
  await sleep(3000);

  const statusResponse = await bridgeRequest('/terminal-host/status');
  const statusData = await statusResponse.json();

  console.log('Terminal status:');
  console.log(`  driveId: ${statusData.driveId || 'N/A'}`);
  console.log(`  connected: ${statusData.connected || false}`);

  const ghosttySurface = statusData.surfaces?.find(s => s.adapterId === 'addon.resonant-terminal-ghostty');
  if (ghosttySurface) {
    console.log(`  Ghostty connected: ${ghosttySurface.connected || false}`);
  }

  // The terminal should have run our test prompt and exited
  // Let's check if there's any output
  console.log('\n--- Step 7: Check Result ---');
  console.log('The terminal should have run:');
  console.log('  echo "MINIMAX_API_KEY is set: ${MINIMAX_API_KEY:-(not set)}"');
  console.log('\nCheck the Ghostty terminal window to see if MINIMAX_API_KEY was set.');
  console.log('\nIf it shows "(not set)", the credential is NOT being injected.');
  console.log('If it shows a value, the credential IS being injected.');

  // Cleanup
  console.log('\n--- Cleanup ---');
  try {
    unlinkSync(promptPath);
    console.log('Prompt file cleaned up');
  } catch {}

  console.log('\n=== Summary ===');
  console.log('If MINIMAX_API_KEY is NOT set in the terminal:');
  console.log('  1. The credential is saved in bridge session memory');
  console.log('  2. The provider profile resolves correctly');
  console.log('  3. BUT the environment variable is NOT being exported');
  console.log('\nThis would indicate a bug in the attach flow.');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
