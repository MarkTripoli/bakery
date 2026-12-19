import { connect, createServer, type Server, type Socket } from "node:net";
import { isIP } from "node:net";
import {
  EGRESS_GATEWAY_KEY,
  GATEWAY_IDLE_MS,
  type GatewayDial,
  newGatewayState,
  serveGatewayClient,
} from "./egress-gateway.ts";

export type EgressEndpoint = Readonly<{ host: string; port: number }>;

export function endpointKey(endpoint: EgressEndpoint): string {
  const host = isIP(endpoint.host) === 6 ? `[${endpoint.host}]` : endpoint.host;
  return `${host}:${endpoint.port}`;
}

export function loopbackPrefix(address: string): string {
  return isIP(address) === 6 ? "128" : "32";
}

export type EgressRoute = Readonly<{
  host: string;
  port: number;
  address: string;
  addToLoopback: boolean;
}>;

export type EgressPlan = Readonly<{
  routes: readonly EgressRoute[];
  hostsFile: string;
}>;

export const EGRESS_NAME_PREFIX = "127.77";
export const MAX_REQUEST_LINE_BYTES = 300;

const HOST_NAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export class EgressEntryInvalidError extends Error {
  constructor(entry: string) {
    super(`EGRESS_ENTRY_INVALID: ${entry}`);
  }
}

export function parseEgressEndpoint(entry: string): EgressEndpoint {
  const separator = entry.lastIndexOf(":");
  if (separator <= 0) throw new EgressEntryInvalidError(entry);
  const rawHost = entry.slice(0, separator).toLowerCase();
  const bracketed = rawHost.startsWith("[") && rawHost.endsWith("]");
  const host = bracketed ? rawHost.slice(1, -1) : rawHost;
  const portText = entry.slice(separator + 1);
  const port = Number(portText);
  const hostValid = bracketed
    ? isIP(host) === 6
    : isIP(host) === 4 || HOST_NAME.test(host);
  if (
    !hostValid || !/^[0-9]{1,5}$/.test(portText) || port < 1 || port > 65535
  ) {
    throw new EgressEntryInvalidError(entry);
  }
  return { host, port };
}

export function parseEgressList(value: string | undefined): EgressEndpoint[] {
  const unique = new Map<string, EgressEndpoint>();
  for (
    const entry of (value ?? "").split(",").map((part) => part.trim()).filter((
      part,
    ) => part !== "")
  ) {
    const endpoint = parseEgressEndpoint(entry);
    unique.set(endpointKey(endpoint), endpoint);
  }
  return [...unique.values()];
}

function isLoopbackAddress(host: string): boolean {
  return host === "localhost" || host === "::1" ||
    (isIP(host) === 4 && host.startsWith("127."));
}

function nameAddress(index: number): string {
  return `${EGRESS_NAME_PREFIX}.${Math.floor(index / 254)}.${
    (index % 254) + 1
  }`;
}

export function planEgress(endpoints: readonly EgressEndpoint[]): EgressPlan {
  const names = new Map<string, string>();
  const routes: EgressRoute[] = endpoints.map(({ host, port }) => {
    if (isLoopbackAddress(host)) {
      return {
        host,
        port,
        address: host === "localhost" ? "127.0.0.1" : host,
        addToLoopback: false,
      };
    }
    if (isIP(host) !== 0) {
      return { host, port, address: host, addToLoopback: true };
    }
    if (!names.has(host)) names.set(host, nameAddress(names.size));
    return { host, port, address: names.get(host)!, addToLoopback: false };
  });
  const hostsFile = [
    "127.0.0.1 localhost",
    "::1 localhost",
    ...[...names].map(([name, address]) => `${address} ${name}`),
    "",
  ].join("\n");
  return { routes, hostsFile };
}

export function nameServiceWithFileHosts(hostConfiguration: string): string {
  const kept = hostConfiguration.split("\n").filter((line) =>
    !/^\s*hosts\s*:/.test(line) && line.trim() !== ""
  );
  return [...kept, "hosts: files", ""].join("\n");
}

export function formatRouteMap(plan: EgressPlan): string {
  return plan.routes
    .map((route) =>
      [
        route.address,
        route.port,
        route.host,
        route.addToLoopback ? "add" : "local",
      ].join(" ")
    )
    .join("\n") + "\n";
}

export function parseRouteMap(text: string): EgressRoute[] {
  return text.split("\n").filter((line) => line !== "").map((line) => {
    const [address, port, host, mode] = line.split(" ");
    return {
      address,
      port: Number(port),
      host,
      addToLoopback: mode === "add",
    };
  });
}

export const TUNNEL_HALF_CLOSE_MS = 5_000;

function bridge(
  first: Socket,
  second: Socket,
  halfCloseMs: number = TUNNEL_HALF_CLOSE_MS,
): void {
  let lingering: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    clearTimeout(lingering);
    first.destroy();
    second.destroy();
  };
  const ended = () => {
    lingering ??= setTimeout(close, halfCloseMs);
  };
  for (const socket of [first, second]) {
    socket.on("error", close);
    socket.on("close", close);
    socket.on("end", ended);
  }
}

export type OuterRelayOptions = Readonly<{
  dial?: (endpoint: EgressEndpoint) => Socket | Promise<Socket>;
  gatewayDial?: GatewayDial;
  gatewayNonce?: string;
  gatewayIdleMs?: number;
  gatewayMaxOpen?: number;
  idleMs?: number;
  halfCloseMs?: number;
}>;

function joinUpstream(
  client: Socket,
  upstream: Socket,
  rest: Buffer,
  idleMs?: number,
  halfCloseMs?: number,
): void {
  if (client.destroyed) {
    upstream.destroy();
    return;
  }
  bridge(client, upstream, halfCloseMs);
  if (idleMs !== undefined) {
    client.setTimeout(idleMs, () => client.destroy());
    upstream.setTimeout(idleMs, () => upstream.destroy());
  }
  const start = () => {
    if (rest.length > 0) upstream.write(rest);
    client.pipe(upstream);
    upstream.pipe(client);
    client.resume();
  };
  if (upstream.connecting) upstream.once("connect", start);
  else start();
}

const relayClients = new WeakMap<Server, Set<Socket>>();

export function closeOuterRelay(server: Server): void {
  server.close();
  for (const client of relayClients.get(server) ?? []) client.destroy();
}

export function serveOuterRelay(
  socketPath: string,
  allowed: readonly EgressEndpoint[],
  options: OuterRelayOptions = {},
): Server {
  const permitted = new Set(allowed.map(endpointKey));
  const gateway = newGatewayState(options.gatewayNonce);
  const gatewayIdleMs = options.gatewayIdleMs ?? GATEWAY_IDLE_MS;
  const dial = options.dial ??
    ((endpoint: EgressEndpoint): Socket | Promise<Socket> =>
      connect({ host: endpoint.host, port: endpoint.port }));
  const clients = new Set<Socket>();
  const server = createServer((client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    let buffered = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(10);
      if (end < 0) {
        if (buffered.length > MAX_REQUEST_LINE_BYTES) client.destroy();
        return;
      }
      client.off("data", onData);
      client.pause();
      const request = buffered.subarray(0, end).toString("utf8");
      const rest = buffered.subarray(end + 1);
      if (!permitted.has(request)) {
        client.destroy();
        return;
      }
      if (request === EGRESS_GATEWAY_KEY) {
        serveGatewayClient(
          gateway,
          client,
          rest,
          (from, upstream, remainder) =>
            joinUpstream(
              from,
              upstream,
              remainder,
              gatewayIdleMs,
              options.halfCloseMs,
            ),
          options.gatewayDial,
          options.gatewayMaxOpen,
        );
        return;
      }
      const endpoint = parseEgressEndpoint(request);
      Promise.resolve(dial(endpoint)).then(
        (upstream) =>
          joinUpstream(
            client,
            upstream,
            rest,
            options.idleMs,
            options.halfCloseMs,
          ),
        () => client.destroy(),
      );
    };
    client.on("data", onData);
    client.on("error", () => client.destroy());
  });
  relayClients.set(server, clients);
  server.listen(socketPath);
  return server;
}

export function serveInnerRelay(
  socketPath: string,
  routes: readonly EgressRoute[],
): Promise<Server[]> {
  return Promise.all(
    routes.map((route) =>
      new Promise<Server>((resolve, reject) => {
        const server = createServer((client) => {
          const outer = connect(socketPath);
          bridge(client, outer);
          outer.on("connect", () => {
            outer.write(`${endpointKey(route)}\n`);
            client.pipe(outer);
            outer.pipe(client);
          });
        });
        server.once("error", reject);
        server.listen(route.port, route.address, () => resolve(server));
      })
    ),
  );
}
