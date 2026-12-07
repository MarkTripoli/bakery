import { readFileSync, writeFileSync } from "node:fs";
import {
  formatRouteMap,
  loopbackPrefix,
  parseEgressList,
  parseRouteMap,
  planEgress,
  serveInnerRelay,
  serveOuterRelay,
} from "../src/egress.ts";

const PARENT_POLL_MS = 500;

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
  const [allowList, hostsPath, mapPath, addressesPath] = args;
  const plan = planEgress(parseEgressList(allowList));
  writeFileSync(hostsPath, plan.hostsFile);
  writeFileSync(mapPath, formatRouteMap(plan));
  writeFileSync(
    addressesPath,
    plan.routes.filter((route) => route.addToLoopback)
      .map((route) => `${route.address}/${loopbackPrefix(route.address)}\n`)
      .join(""),
  );
} else if (mode === "outer") {
  const [socketPath, allowList, parentPid, readyPath] = args;
  exitWithParent(Number(parentPid));
  const server = serveOuterRelay(socketPath, parseEgressList(allowList));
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
