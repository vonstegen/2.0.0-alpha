#!/bin/bash

# Simple test script for terminal launch

echo "=== TERMINAL LAUNCH E2E TEST ==="
echo ""

# Check if bridge is running
echo "1. Checking bridge..."
if ! curl -s http://127.0.0.1:47773/healthz | grep -q '"ok":true'; then
  echo "✗ Bridge not running"
  echo ""
  echo "Start bridge with:"
  echo "  node browser-first/host/run-bridge-minimal.mjs --bridge-port=47773"
  exit 1
fi
echo "✓ Bridge is healthy"

# Get tokens
echo ""
echo "2. Getting tokens..."
CONFIG_FILE="$HOME/Developer/Projects/resonant-os/2.0.0-alpha/browser-first/resonantos-side-panel-extension/src/bridge-config.generated.js"

if [ ! -f "$CONFIG_FILE" ]; then
  echo "✗ Config file not found"
  exit 1
fi

BRIDGE_TOKEN=$(grep -o '"bridgeToken":"[^"]*"' "$CONFIG_FILE" | cut -d'"' -f4)
BOOTSTRAP_TOKEN=$(grep -o '"capabilityBootstrapToken":"[^"]*"' "$CONFIG_FILE" | cut -d'"' -f4)

echo "✓ Bridge token: ${BRIDGE_TOKEN:0:8}..."
echo "✓ Bootstrap token: ${BOOTSTRAP_TOKEN:0:8}..."

# Get capability token
echo ""
echo "3. Getting capability token..."
CAP_RESPONSE=$(curl -s -X POST http://127.0.0.1:47773/api/capability-tokens \
  -H "Content-Type: application/json" \
  -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
  -H "X-ResonantOS-Capability-Bootstrap-Token: $BOOTSTRAP_TOKEN" \
  -d '{"capabilities": ["addon-runtime-control"]}')

CAP_TOKEN=$(echo "$CAP_RESPONSE" | jq -r '.capabilityTokens["addon-runtime-control"]')

if [ -z "$CAP_TOKEN" ] || [ "$CAP_TOKEN" = "null" ]; then
  echo "✗ Failed to get capability token"
  echo "$CAP_RESPONSE"
  exit 1
fi

echo "✓ Capability token: ${CAP_TOKEN:0:8}..."

# Check registry
echo ""
echo "4. Checking registry..."
REGISTRY=$(curl -s http://127.0.0.1:47773/addons/registry \
  -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
  -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN")

REVISION=$(echo "$REGISTRY" | jq -r '.state.revision')
GHOSTTY_ENABLED=$(echo "$REGISTRY" | jq -r '.state.installations["addon.resonant-terminal-ghostty"].enabled')
GHOSTTY_GRANTED=$(echo "$REGISTRY" | jq -r '.state.installations["addon.resonant-terminal-ghostty"].grants[0].granted')

echo "✓ Registry accessible"
echo "  Revision: $REVISION"
echo "  Ghostty enabled: $GHOSTTY_ENABLED"
echo "  Ghostty granted: $GHOSTTY_GRANTED"

# Enable Ghostty if needed
if [ "$GHOSTTY_ENABLED" != "true" ]; then
  echo ""
  echo "5. Enabling Ghostty..."
  ENABLE_RESULT=$(curl -s -X POST http://127.0.0.1:47773/addons/enabled \
    -H "Content-Type: application/json" \
    -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
    -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN" \
    -d "{\"addonId\": \"addon.resonant-terminal-ghostty\", \"enabled\": true, \"expectedRevision\": $REVISION}")

  if echo "$ENABLE_RESULT" | grep -q '"ok":true'; then
    echo "✓ Ghostty enabled"
    REVISION=$(echo "$ENABLE_RESULT" | jq -r '.revision')
  else
    echo "✗ Failed to enable Ghostty"
    echo "$ENABLE_RESULT"
    exit 1
  fi
else
  echo ""
  echo "5. Ghostty already enabled ✓"
fi

# Grant capability if needed
if [ "$GHOSTTY_GRANTED" != "true" ]; then
  echo ""
  echo "6. Granting terminal-host capability..."
  GRANT_RESULT=$(curl -s -X POST http://127.0.0.1:47773/addons/grants \
    -H "Content-Type: application/json" \
    -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
    -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN" \
    -d "{\"addonId\": \"addon.resonant-terminal-ghostty\", \"grants\": [{\"capability\": \"terminal-host\", \"granted\": true, \"scope\": \"system\", \"revocationBehavior\": \"degrade\"}], \"consent\": true, \"expectedRevision\": $REVISION}")

  if echo "$GRANT_RESULT" | grep -q '"ok":true'; then
    echo "✓ Capability granted"
    REVISION=$(echo "$GRANT_RESULT" | jq -r '.revision')
  else
    echo "✗ Failed to grant capability"
    echo "$GRANT_RESULT"
    exit 1
  fi
else
  echo ""
  echo "6. Capability already granted ✓"
fi

# Write prompt
echo ""
echo "7. Writing prompt..."
PROMPT_RESULT=$(curl -s -X POST http://127.0.0.1:47773/terminal-host/prompt \
  -H "Content-Type: application/json" \
  -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
  -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN" \
  -d '{"text": "You are a helpful AI assistant in the ResonantOS terminal."}')

PROMPT_PATH=$(echo "$PROMPT_RESULT" | jq -r '.promptPath')
PROMPT_VALID=$(echo "$PROMPT_RESULT" | jq -r '.valid')

if [ "$PROMPT_VALID" != "true" ]; then
  echo "✗ Failed to write prompt"
  echo "$PROMPT_RESULT"
  exit 1
fi

echo "✓ Prompt written: $PROMPT_PATH"

# Launch terminal
echo ""
echo "8. 🚀 LAUNCHING GHOSTTY TERMINAL..."
LAUNCH_RESULT=$(curl -s -X POST http://127.0.0.1:47773/terminal-host/launch \
  -H "Content-Type: application/json" \
  -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
  -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN" \
  -d "{\"agentId\": \"pi\", \"terminalAddonId\": \"addon.resonant-terminal-ghostty\", \"promptPath\": \"$PROMPT_PATH\"}")

LAUNCH_ID=$(echo "$LAUNCH_RESULT" | jq -r '.launchId')
LAUNCH_ACCEPTED=$(echo "$LAUNCH_RESULT" | jq -r '.launchAccepted')

if [ "$LAUNCH_ACCEPTED" != "true" ]; then
  echo "✗ Launch failed"
  echo "$LAUNCH_RESULT"
  exit 1
fi

echo "✅ LAUNCH ACCEPTED: $LAUNCH_ID"
echo "  Executable: $(echo "$LAUNCH_RESULT" | jq -r '.executablePath')"

# Wait for connection
echo ""
echo "9. Waiting for terminal to connect..."
sleep 5

# Check status
STATUS=$(curl -s http://127.0.0.1:47773/terminal-host/status \
  -H "X-ResonantOS-Bridge-Token: $BRIDGE_TOKEN" \
  -H "X-ResonantOS-Bridge-Capability-Token: $CAP_TOKEN")

DRIVE_ID=$(echo "$STATUS" | jq -r '.driveId')
GHOSTTY_CONNECTED=$(echo "$STATUS" | jq -r '.surfaces[] | select(.adapterId == "addon.resonant-terminal-ghostty") | .connected')

echo ""
echo "10. Checking connection status..."
if [ "$GHOSTTY_CONNECTED" = "true" ]; then
  echo "✅✅✅ GHOSTTY IS CONNECTED!"
else
  echo "✗ Ghostty is NOT connected"
fi

if [ "$DRIVE_ID" = "ghostty" ]; then
  echo "✓ Drive ID: ghostty"
else
  echo "✗ Drive ID: $DRIVE_ID (expected 'ghostty')"
fi

# Check process
echo ""
echo "11. Verifying Ghostty process..."
GHOSTTY_PROCS=$(ps aux | grep -i ghostty | grep -v grep | wc -l)

if [ "$GHOSTTY_PROCS" -gt 0 ]; then
  echo "✅ Found $GHOSTTY_PROCS Ghostty process(es)"
  ps aux | grep -i ghostty | grep -v grep | head -2
else
  echo "✗ No Ghostty processes found"
fi

# Summary
echo ""
echo "=============================================="
if [ "$GHOSTTY_CONNECTED" = "true" ] && [ "$DRIVE_ID" = "ghostty" ] && [ "$GHOSTTY_PROCS" -gt 0 ]; then
  echo "✅✅✅ ALL TESTS PASSED - TERMINAL LAUNCHED!"
  exit 0
else
  echo "❌ Some tests failed"
  exit 1
fi
