#!/usr/bin/env node
// Debug script to trace credential resolution in terminal attach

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
    'POST /terminal-host/launch': 'addon-runtime-control',
    'POST /terminal-host/session/attach': 'addon-runtime-control'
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
  console.log('=== Tracing Terminal Credential Resolution ===\n');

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

  // Verify the credential is in session memory
  console.log('\n--- Step 2: Verify Credential in Session Memory ---');
  const statusResponse = await bridgeRequest('/providers/status');
  const statusData = await statusResponse.json();

  const minimaxProvider = statusData.providers?.find(p => p.id === 'shared-minimax');
  console.log('MiniMax provider status:');
  console.log(`  configured: ${minimaxProvider?.configured}`);
  console.log(`  credentialPreview: ${minimaxProvider?.credentialPreview}`);

  // Now simulate what happens when terminal attaches
  console.log('\n--- Step 3: Simulate Terminal Attach ---');

  // The terminal attach flow:
  // 1. ros-session attach --provider-profile-id shared-minimax
  // 2. POST /terminal-host/session/attach with providerProfileId
  // 3. Route calls hostTerminal.resolveCredential('shared-minimax')
  // 4. hostTerminal.resolveCredential calls getProfile + resolveSecret
  // 5. getProfile finds the profile in allProviderProfiles()
  // 6. resolveSecret reads from readProviderSecrets()
  // 7. The credential is returned as { name: 'MINIMAX_API_KEY', value: '...' }
  // 8. The env is built with MINIMAX_API_KEY=...

  // Let's check if the profile exists
  console.log('\nChecking if profile exists...');
  const profiles = statusData.providers || [];
  const minimaxProfile = profiles.find(p => p.id === 'shared-minimax');

  if (!minimaxProfile) {
    console.error('ERROR: shared-minimax profile not found!');
    process.exit(1);
  }

  console.log('Profile found:');
  console.log(`  id: ${minimaxProfile.id}`);
  console.log(`  providerType: ${minimaxProfile.providerType}`);
  console.log(`  templateId: ${minimaxProfile.templateId || 'N/A'}`);

  // Check if it resolves to a PI-native family
  const PI_NATIVE_PROVIDER_FAMILIES = {
    openai: 'OPENAI_API_KEY',
    openrouter: 'OPENROUTER_API_KEY',
    xai: 'XAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    minimax: 'MINIMAX_API_KEY',
    zai: 'ZAI_API_KEY',
  };

  function providerFamily(profile) {
    const identity = String(profile?.templateId ?? profile?.providerType ?? "").trim().toLowerCase();
    return PI_NATIVE_PROVIDER_FAMILIES[identity] ? identity : null;
  }

  const family = providerFamily(minimaxProfile);
  console.log(`\nProvider family: ${family || 'null'}`);

  if (!family) {
    console.error('ERROR: Profile does NOT resolve to a PI-native family!');
    console.error('This means resolveCredential will return null.');
    console.error('\nExpected: family should be "minimax"');
    console.error(`Actual: templateId=${minimaxProfile.templateId || 'N/A'}, providerType=${minimaxProfile.providerType}`);
    process.exit(1);
  }

  console.log(`✓ Profile resolves to family: ${family}`);
  console.log(`✓ Will inject env var: ${PI_NATIVE_PROVIDER_FAMILIES[family]}`);

  // Now check if the credential is actually in readProviderSecrets
  console.log('\n--- Step 4: Check Credential in Secrets ---');
  console.log('The credential should be in the bridge session memory.');
  console.log(`Credential preview: ${minimaxProfile.credentialPreview}`);

  if (minimaxProfile.credentialPreview === 'missing') {
    console.error('ERROR: Credential is NOT in session memory!');
    console.error('The credential was not saved properly.');
    process.exit(1);
  }

  console.log('✓ Credential is in session memory');

  // Simulate the attach request
  console.log('\n--- Step 5: Simulate Attach Request ---');

  // Create a test session ID and token
  const testSessionId = `test-session-${Date.now()}`;
  const testToken = `test-token-${Date.now()}`;

  // Write a test token file
  const tokenFile = `/tmp/ros-test-token-${Date.now()}.token`;
  writeFileSync(tokenFile, testToken, { mode: 0o600 });

  console.log(`Test session ID: ${testSessionId}`);
  console.log(`Test token file: ${tokenFile}`);

  // Make the attach request
  const attachResponse = await bridgeRequest('/terminal-host/session/attach', {
    method: 'POST',
    body: JSON.stringify({
      sessionId: testSessionId,
      token: testToken,
      providerProfileId: 'shared-minimax'
    })
  });

  console.log('\nAttach response:');
  const attachData = await attachResponse.json();
  console.log(JSON.stringify(attachData, null, 2));

  // Check if the env contains MINIMAX_API_KEY
  if (attachData.ok && attachData.env) {
    console.log('\n--- Step 6: Check Injected Environment ---');

    // Parse the env exports
    const env = {};
    if (Array.isArray(attachData.env)) {
      for (const line of attachData.env) {
        const match = line.match(/export\s+(\w+)="(.*)"/);
        if (match) {
          env[match[1]] = match[2];
        }
      }
    }

    console.log('Environment variables in attach response:');
    for (const [key, value] of Object.entries(env)) {
      if (key.includes('MINIMAX') || key.includes('API') || key.includes('ROS')) {
        console.log(`  ${key}: ${value.length > 20 ? value.slice(0, 20) + '...' : value}`);
      }
    }

    if (env.MINIMAX_API_KEY) {
      console.log('\n✓ MINIMAX_API_KEY is present in the attach response!');
      console.log(`  Value: ${env.MINIMAX_API_KEY.slice(0, 20)}...`);
    } else {
      console.error('\n✗ MINIMAX_API_KEY is NOT in the attach response!');
      console.error('This is why the terminal is getting connection errors.');
    }
  }

  // Cleanup
  try {
    unlinkSync(tokenFile);
  } catch {}

  console.log('\n=== Summary ===');
  console.log('The credential resolution flow:');
  console.log('1. ros-session attach --provider-profile-id shared-minimax');
  console.log('2. POST /terminal-host/session/attach with providerProfileId');
  console.log('3. Route calls hostTerminal.resolveCredential("shared-minimax")');
  console.log('4. resolveCredential calls getProfile + resolveSecret');
  console.log('5. getProfile finds profile with providerType="minimax"');
  console.log('6. resolveSecret reads from readProviderSecrets()');
  console.log('7. Returns { name: "MINIMAX_API_KEY", value: "..." }');
  console.log('8. Env is built with MINIMAX_API_KEY=...');
  console.log('9. pi command uses MINIMAX_API_KEY for authentication');

  console.log('\nIf you\'re seeing connection errors:');
  console.log('1. Check if MINIMAX_API_KEY is in the terminal env');
  console.log('2. Verify the API key value is correct');
  console.log('3. Check if pi is reading the env var correctly');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
