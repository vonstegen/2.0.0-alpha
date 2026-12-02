#!/usr/bin/env node

console.log('Checking MiniMax provider configuration...\n');

try {
  const res = await fetch('http://127.0.0.1:47773/providers/status');
  const data = await res.json();

  console.log('Total providers:', data.providers?.length || 0);

  // Find MiniMax
  const minimax = data.providers?.find(p =>
    p.templateId?.toLowerCase() === 'minimax' ||
    p.providerType?.toLowerCase() === 'minimax' ||
    p.id?.toLowerCase().includes('minimax')
  );

  if (minimax) {
    console.log('\nMiniMax provider found:');
    console.log('  ID:', minimax.id);
    console.log('  Label:', minimax.label);
    console.log('  Template ID:', minimax.templateId);
    console.log('  Configured:', minimax.configured);
    console.log('  Has credential:', !!minimax.hasCredential);
  } else {
    console.log('\n❌ MiniMax provider NOT found');
    console.log('\nAvailable providers:');
    data.providers?.forEach(p => {
      console.log(`  - ${p.label} (${p.templateId || p.providerType}) - configured: ${p.configured}`);
    });
  }

  // Check terminal sessions
  const statusRes = await fetch('http://127.0.0.1:47773/terminal-host/status');
  const status = await statusRes.json();

  console.log('\n\nTerminal sessions:', status.sessions?.length || 0);
  status.sessions?.forEach(s => {
    console.log(`  - Session ${s.sessionId}: ${s.status}`);
  });

} catch (err) {
  console.error('Error:', err.message);
}
