#!/usr/bin/env node
// Comprehensive test of terminal credential injection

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
  console.log('=== Comprehensive Terminal Credential Test ===\n');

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
  console.log('✓ Credential saved:', credData.configured);

  // Verify credential is in session memory
  console.log('\n--- Step 2: Verify Credential in Session Memory ---');
  const statusResponse = await bridgeRequest('/providers/status');
  const statusData = await statusResponse.json();

  const minimaxProvider = statusData.providers?.find(p => p.id === 'shared-minimax');
  if (!minimaxProvider) {
    console.error('✗ MiniMax provider not found!');
    process.exit(1);
  }

  console.log('MiniMax provider status:');
  console.log(`  configured: ${minimaxProvider.configured ? '✓' : '✗'}`);
  console.log(`  credentialPreview: ${minimaxProvider.credentialPreview}`);

  if (!minimaxProvider.configured) {
    console.error('\n✗ Credential is NOT in session memory!');
    console.error('This is the root cause of the connection errors.');
    process.exit(1);
  }

  // Write a test prompt that checks the environment
  console.log('\n--- Step 3: Write Test Prompt ---');
  const promptDir = path.join(os.homedir(), 'ResonantOS_User', 'BrowserFirst', 'Prompts');
  mkdirSync(promptDir, { recursive: true });
  const promptPath = path.join(promptDir, `test-credential-${Date.now()}.txt`);

  const testScript = `
# Test if MINIMAX_API_KEY is set
echo "=== Environment Check ==="
echo "MINIMAX_API_KEY: \${MINIMAX_API_KEY:-(not set)}"
echo ""

# Test what pi sees
echo "=== Pi Configuration ==="
pi config show 2>&1 || echo "(pi config failed)"
echo ""

# Test if pi can use the environment
echo "=== Environment Variables ==="
env | grep -E "(MINIMAX|API)" || echo "(no API keys found)"
echo ""

echo "=== Test Complete ==="
exit 0
`;

  writeFileSync(promptPath, testScript, { mode: 0o600 });
  console.log('✓ Test prompt written:', promptPath);

  // Enable and grant
  console.log('\n--- Step 4: Enable Ghostty ---');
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

    if (enableResponse.ok) {
      console.log('✓ Ghostty enabled');
    }
  } else {
    console.log('✓ Ghostty already enabled');
  }

  console.log('\n--- Step 5: Grant terminal-host ---');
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

    if (grantResponse.ok) {
      console.log('✓ terminal-host granted');
    }
  } else {
    console.log('✓ terminal-host already granted');
  }

  // Launch terminal
  console.log('\n--- Step 6: Launch Terminal ---');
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
    console.error('✗ Launch failed:', JSON.stringify(launchError, null, 2));
    process.exit(1);
  }

  const launchData = await launchResponse.json();
  console.log('✓ Launch succeeded');
  console.log(`  launchId: ${launchData.launchId}`);

  // Wait for terminal
  console.log('\n--- Step 7: Wait for Terminal ---');
  await sleep(3000);

  const statusResponse2 = await bridgeRequest('/terminal-host/status');
  const statusData2 = await statusResponse2.json();

  console.log('Terminal status:');
  console.log(`  driveId: ${statusData2.driveId || 'N/A'}`);
  console.log(`  connected: ${statusData2.connected ? '✓' : '✗'}`);

  // Cleanup
  console.log('\n--- Cleanup ---');
  try {
    unlinkSync(promptPath);
    console.log('✓ Prompt file cleaned up');
  } catch {}

  console.log('\n=== Results ===');
  console.log('Check the Ghostty terminal window for the output of:');
  console.log('  - MINIMAX_API_KEY check');
  console.log('  - pi config show');
  console.log('  - env | grep MINIMAX');
  console.log('\nIf MINIMAX_API_KEY shows "(not set)", the credential is NOT being injected.');
  console.log('If it shows a value, the credential IS being injected and the issue is with pi.');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
