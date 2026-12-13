#!/usr/bin/env bash
set -u
W=$1
cd "$W"
echo "commit: $(git rev-parse --short HEAD); apps/worker/src/tool-gateway.ts blob: $(git hash-object apps/worker/src/tool-gateway.ts)"
rm -f /tmp/claude-1000/s/949101931985/scratchpad/gw1698/mcp.json
sleep 60 | /home/marktripoli/.local/share/mise/installs/node/24.23.0/bin/node /tmp/claude-1000/s/949101931985/scratchpad/gw1698/gw.ts /tmp/claude-1000/s/949101931985/scratchpad/gw1698/mcp.json &
GW=$!
for i in $(seq 1 50); do [ -s /tmp/claude-1000/s/949101931985/scratchpad/gw1698/mcp.json ] && break; sleep 0.2; done
CL=/home/marktripoli/.local/share/mise/installs/claude/2.1.341/claude
$CL --version
cd /tmp/claude-1000/s/949101931985/scratchpad/gw1698
set -x
$CL -p --output-format stream-json --verbose --debug mcp --mcp-config /tmp/claude-1000/s/949101931985/scratchpad/gw1698/mcp.json --strict-mcp-config --allowedTools mcp__bakery --tools Read -- "Call the bakery whoami tool and print its raw result. If the bakery server is unavailable, say exactly why." 2>/tmp/claude-1000/s/949101931985/scratchpad/gw1698/debug.log | grep -o -E '"mcp_servers":\[[^]]*\]|"result":"[^"]*"'
{ set +x; } 2>/dev/null
echo "--- claude debug lines about the bakery server:"
grep -i -E "bakery.*(protocol|fail|error|version|discover|initialize)|protocol version" /tmp/claude-1000/s/949101931985/scratchpad/gw1698/debug.log | cut -c1-400 | head -20
kill $GW 2>/dev/null
