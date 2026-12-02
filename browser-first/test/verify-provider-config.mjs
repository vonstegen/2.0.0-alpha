#!/usr/bin/env node

console.log('=== Checking Provider Configuration ===\n');

try {
  // Check provider status
  const res = await fetch('http://127.0.0.1:47773/providers/status');
  const data = await res.json();

  console.log('Total providers:', data.providers?.length || 0);

  // Find configured providers
  const configured = data.providers?.filter(p => p.configured) || [];
  console.log('Configured providers:', configured.length);

  if (configured.length === 0) {
    console.log('\n❌ NO CONFIGURED PROVIDERS FOUND');
    console.log('\nYou need to configure a provider in Settings → Providers');
    console.log('Supported providers: openai, openrouter, xai, deepseek, minimax, zai');
    process.exit(1);
  }

  console.log('\nConfigured providers:');
  configured.forEach(p => {
    console.log(`  ✓ ${p.label} (${p.id})`);
    console.log(`    templateId: ${p.templateId || p.providerType}`);
    console.log(`    family: ${(p.templateId || p.providerType)?.toLowerCase()}`);
  });

  // Check if MiniMax is configured
  const minimax = configured.find(p =>
    (p.templateId || p.providerType)?.toLowerCase() === 'minimax'
  );

  if (minimax) {
    console.log('\n✅ MiniMax is configured!');
    console.log('   Provider ID:', minimax.id);
    console.log('   Label:', minimax.label);
    console.log('\nYou should see this in the "Provider credential" dropdown in the Terminals workspace.');
    console.log('\nTo use it:');
    console.log('1. Open the Terminals workspace');
    console.log('2. Find the "Provider credential" dropdown');
    console.log('3. Select MiniMax');
    console.log('4. Write a prompt');
    console.log('5. Click "Open in Terminal"');
  } else {
    console.log('\n❌ MiniMax is NOT configured');
    console.log('\nConfigured providers:', configured.map(p => p.templateId || p.providerType).join(', '));
    console.log('\nPlease configure MiniMax in Settings → Providers');
  }

  // Check terminal status
  const statusRes = await fetch('http://127.0.0.1:47773/terminal-host/status');
  const status = await statusRes.json();

  console.log('\n\nTerminal status:');
  console.log('  Connected:', status.connected);
  console.log('  Drive ID:', status.driveId || 'none');
  console.log('  Sessions:', status.sessions?.length || 0);

  if (status.sessions?.length > 0) {
    console.log('\nActive sessions:');
    status.sessions.forEach(s => {
      console.log(`  - ${s.sessionId}: ${s.status}`);
    });
  }

} catch (err) {
  console.error('Error:', err.message);
  console.log('\nMake sure the bridge is running:');
  console.log('  node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773');
}
