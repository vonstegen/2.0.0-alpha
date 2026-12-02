#!/usr/bin/env node
// Debug script to trace credential resolution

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
  console.log('=== Debugging Credential Resolution ===\n');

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

  // Step 1: Check current provider status
  console.log('--- Step 1: Check Provider Status ---');
  const statusResponse = await bridgeRequest('/providers/status');
  const statusData = await statusResponse.json();

  const minimaxProvider = statusData.providers?.find(p => p.id === 'shared-minimax');
  if (!minimaxProvider) {
    console.error('MiniMax provider not found in status');
    process.exit(1);
  }

  console.log('MiniMax provider status:');
  console.log(`  id: ${minimaxProvider.id}`);
  console.log(`  providerType: ${minimaxProvider.providerType}`);
  console.log(`  templateId: ${minimaxProvider.templateId || 'N/A'}`);
  console.log(`  configured: ${minimaxProvider.configured}`);
  console.log(`  credentialPreview: ${minimaxProvider.credentialPreview}`);

  if (!minimaxProvider.configured) {
    console.log('\n⚠️  MiniMax is NOT configured. Saving test credential...');

    const testCredential = `test-minimax-key-${Date.now()}`;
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
    console.log('Credential saved:', credData);

    // Re-check status
    const statusResponse2 = await bridgeRequest('/providers/status');
    const statusData2 = await statusResponse2.json();
    const minimaxProvider2 = statusData2.providers?.find(p => p.id === 'shared-minimax');

    console.log('\nUpdated MiniMax status:');
    console.log(`  configured: ${minimaxProvider2.configured}`);
    console.log(`  credentialPreview: ${minimaxProvider2.credentialPreview}`);
  }

  // Step 2: Check the PI_NATIVE_PROVIDER_MAP
  console.log('\n--- Step 2: Check PI_NATIVE_PROVIDER_MAP ---');

  const PI_NATIVE_PROVIDER_MAP = {
    openai: { piProvider: 'openai', envVar: 'OPENAI_API_KEY' },
    openrouter: { piProvider: 'openrouter', envVar: 'OPENROUTER_API_KEY' },
    xai: { piProvider: 'xai', envVar: 'XAI_API_KEY' },
    deepseek: { piProvider: 'deepseek', envVar: 'DEEPSEEK_API_KEY' },
    minimax: { piProvider: 'minimax', envVar: 'MINIMAX_API_KEY' },
    zai: { piProvider: 'zai', envVar: 'ZAI_API_KEY' },
  };

  console.log('PI_NATIVE_PROVIDER_MAP entries:');
  for (const [key, value] of Object.entries(PI_NATIVE_PROVIDER_MAP)) {
    console.log(`  ${key}: piProvider=${value.piProvider}, envVar=${value.envVar}`);
  }

  // Step 3: Simulate providerFamily resolution
  console.log('\n--- Step 3: Simulate providerFamily Resolution ---');

  function providerFamily(profile) {
    const identity = String(profile?.templateId ?? profile?.providerType ?? "").trim().toLowerCase();
    return PI_NATIVE_PROVIDER_MAP[identity] ? identity : null;
  }

  const family = providerFamily(minimaxProvider);
  console.log(`providerFamily(shared-minimax): ${family || 'null'}`);

  if (!family) {
    console.error('\n❌ ERROR: shared-minimax does NOT resolve to a PI-native family!');
    console.error('This means the provider dropdown will be empty.');
    console.error('\nExpected: family should be "minimax"');
    console.error(`Actual: templateId=${minimaxProvider.templateId || 'N/A'}, providerType=${minimaxProvider.providerType}`);
    process.exit(1);
  } else {
    console.log(`✓ Provider resolves to family: ${family}`);
    console.log(`✓ Will inject env var: ${PI_NATIVE_PROVIDER_MAP[family].envVar}`);
  }

  // Step 4: Check terminal status
  console.log('\n--- Step 4: Check Terminal Status ---');
  const terminalResponse = await bridgeRequest('/terminal-host/status');
  const terminalData = await terminalResponse.json();

  console.log('Terminal status:');
  console.log(`  driveId: ${terminalData.driveId || 'N/A'}`);
  console.log(`  connected: ${terminalData.connected || false}`);

  const ghosttySurface = terminalData.surfaces?.find(s => s.adapterId === 'addon.resonant-terminal-ghostty');
  if (ghosttySurface) {
    console.log(`  Ghostty connected: ${ghosttySurface.connected || false}`);
  }

  // Step 5: Check if terminal is actually using MiniMax
  if (terminalData.connected) {
    console.log('\n--- Step 5: Check Active Session ---');
    console.log('Terminal is connected. Checking if it\'s using MiniMax...');

    // The terminal should have MINIMAX_API_KEY set in its environment
    // We can't directly inspect the environment, but we can check the session metadata

    if (terminalData.sessions && terminalData.sessions.length > 0) {
      console.log('Active sessions:', terminalData.sessions.length);
      for (const session of terminalData.sessions) {
        console.log(`  Session ${session.sessionId}:`);
        console.log(`    status: ${session.status || 'unknown'}`);
        // Check if there's metadata about the provider
        if (session._meta) {
          const meta = JSON.parse(session._meta);
          console.log(`    providerProfileId: ${meta.providerProfileId || 'N/A'}`);
        }
      }
    }
  }

  console.log('\n=== Summary ===');
  console.log('✓ MiniMax provider is configured');
  console.log('✓ Provider resolves to PI-native family "minimax"');
  console.log('✓ Credential will be injected as MINIMAX_API_KEY');

  if (terminalData.connected) {
    console.log('✓ Terminal is connected');
    console.log('\nIf you\'re seeing connection errors in the terminal, check:');
    console.log('1. The MiniMax API key is valid');
    console.log('2. The terminal session is using the injected credential');
    console.log('3. Run `echo $MINIMAX_API_KEY` in the terminal to verify');
  } else {
    console.log('⚠️  Terminal is not connected');
    console.log('Launch the terminal to test the credential injection');
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
