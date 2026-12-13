#!/usr/bin/env bash
set -u
W=$1
HERE=$(cd "$(dirname "$0")" && pwd)
NODE=${NODE:-node}
CL=${CLAUDE:-claude}
WORK=$(mktemp -d)
cd "$W"
echo "commit: $(git rev-parse HEAD); apps/worker/src/tool-gateway.ts blob: $(git hash-object apps/worker/src/tool-gateway.ts); tree: $(git status --porcelain --untracked-files=no | wc -l) tracked changes"
sleep 60 | $NODE "$HERE/gateway-harness.ts" "$W" "$WORK/mcp.json" &
GW=$!
for i in $(seq 1 50); do [ -s "$WORK/mcp.json" ] && break; sleep 0.2; done
$CL --version
cd "$WORK"
set -x
$CL -p --output-format stream-json --verbose --debug-file "$WORK/debug.log" --mcp-config "$WORK/mcp.json" --strict-mcp-config --allowedTools mcp__bakery --tools Read -- "Call the bakery whoami tool and print its raw result. If the bakery server is unavailable, say exactly why." 2>/dev/null | grep -o -E '"mcp_servers":\[[^]]*\]|"result":"[^"]*"'
{ set +x; } 2>/dev/null
echo "--- claude debug lines about the bakery server:"
grep -i -E "bakery.*(protocol|fail|error|version|connect|initialize)|protocol version" "$WORK/debug.log" | cut -c1-400 | head -20
kill $GW 2>/dev/null
rm -rf "$WORK"
