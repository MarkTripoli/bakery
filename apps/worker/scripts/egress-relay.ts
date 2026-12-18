import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  formatRouteMap,
  loopbackPrefix,
  nameServiceWithFileHosts,
  parseEgressList,
  parseRouteMap,
  planEgress,
  serveInnerRelay,
  serveOuterRelay,
} from "../src/egress.ts";
import { newGatewayNonce } from "../src/egress-gateway.ts";

const PARENT_POLL_MS = 500;
const HOST_NAME_SERVICE = "/etc/nsswitch.conf";

function exitWithParent(parentPid: number): void {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      process.exit(0);
    }
  }, PARENT_POLL_MS).unref();
}

const [mode, ...args] = process.argv.slice(2);

if (mode === "plan") {
  const [allowList, hostsPath, mapPath, addressesPath, nameServicePath] = args;
  const plan = planEgress(parseEgressList(allowList));
  writeFileSync(hostsPath, plan.hostsFile);
  writeFileSync(mapPath, formatRouteMap(plan));
  writeFileSync(
    addressesPath,
    plan.routes.filter((route) => route.addToLoopback)
      .map((route) => `${route.address}/${loopbackPrefix(route.address)}\n`)
      .join(""),
  );
  if (nameServicePath !== undefined) {
    writeFileSync(
      nameServicePath,
      nameServiceWithFileHosts(
        existsSync(HOST_NAME_SERVICE)
          ? readFileSync(HOST_NAME_SERVICE, "utf8")
          : "",
      ),
    );
  }
} else if (mode === "outer") {
  const [socketPath, allowList, parentPid, readyPath, noncePath] = args;
  exitWithParent(Number(parentPid));
  const gatewayNonce = newGatewayNonce();
  if (noncePath !== undefined) {
    writeFileSync(noncePath, `${gatewayNonce}\n`, { mode: 0o600 });
  }
  const server = serveOuterRelay(socketPath, parseEgressList(allowList), {
    gatewayNonce,
  });
  server.on("listening", () => writeFileSync(readyPath, "ready\n"));
} else if (mode === "inner") {
  const [socketPath, mapPath, parentPid, readyPath] = args;
  exitWithParent(Number(parentPid));
  await serveInnerRelay(
    socketPath,
    parseRouteMap(readFileSync(mapPath, "utf8")),
  );
  writeFileSync(readyPath, "ready\n");
} else {
  console.error("EGRESS_MODE_UNKNOWN");
  process.exit(64);
}
