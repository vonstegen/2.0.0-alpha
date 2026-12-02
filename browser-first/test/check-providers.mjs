#!/usr/bin/env node

console.log('Checking provider status...\n');

try {
  const res = await fetch('http://127.0.0.1:47773/providers/status');
  const data = await res.json();

  console.log('Providers:', data.providers?.length || 0);
  console.log('\nConfigured providers:');

  const configured = data.providers?.filter(p => p.configured) || [];
  configured.forEach(p => {
    console.log(`  - ${p.label} (${p.id})`);
    console.log(`    templateId: ${p.templateId}`);
    console.log(`    family: ${p.templateId?.toLowerCase()}`);
  });

  console.log('\nPi-native families:', ['openai', 'openrouter', 'xai', 'deepseek', 'minimax', 'zai']);

} catch (err) {
  console.error('Error:', err.message);
}
