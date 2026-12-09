import { randomBytes, timingSafeEqual } from "node:crypto";
import dns from "node:dns";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { CHECK_HOST_PORT, isCheckHost } from "./check-hosts.ts";

export const EGRESS_GATEWAY_ADDRESS = "127.77.255.254";
export const EGRESS_GATEWAY_PORT = 7443;
export const EGRESS_GATEWAY_KEY =
  `${EGRESS_GATEWAY_ADDRESS}:${EGRESS_GATEWAY_PORT}`;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_COMMAND_BYTES = 400;
const NEWLINE = 10;

const NON_PUBLIC = (() => {
  const list = new BlockList();
  for (
    const [network, prefix] of [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.0.2.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
      ["224.0.0.0", 4],
      ["240.0.0.0", 4],
    ] as const
  ) list.addSubnet(network, prefix, "ipv4");
  for (
    const [network, prefix] of [
      ["::", 128],
      ["::1", 128],
      ["64:ff9b::", 96],
      ["100::", 64],
      ["2001::", 32],
      ["2002::", 16],
      ["2001:db8::", 32],
      ["fc00::", 7],
      ["fe80::", 10],
      ["ff00::", 8],
    ] as const
  ) list.addSubnet(network, prefix, "ipv6");
  return list;
})();

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 6 && address.toLowerCase().startsWith("::ffff:")) return false;
  return !NON_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
}

export type GatewayDial = (host: string, port: number) => Promise<Socket>;

export type GatewayResolve = (
  host: string,
) => Promise<{ address: string; family: number }[]>;

const resolveHost: GatewayResolve = (host) =>
  dns.promises.lookup(host, { all: true, verbatim: true });

export async function dialPublicHost(
  host: string,
  port: number,
  resolve: GatewayResolve = resolveHost,
): Promise<Socket> {
  const addresses = await resolve(host);
  if (
    addresses.length === 0 ||
    !addresses.every((entry) => isPublicAddress(entry.address))
  ) {
    throw new Error("GATEWAY_TARGET_NOT_PUBLIC");
  }
  const ordered = [...addresses].sort((a, b) => a.family - b.family);
  return connect({ host: ordered[0]!.address, port });
}

export function newGatewayToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokensMatch(expected: string | undefined, given: string): boolean {
  if (expected === undefined || !TOKEN.test(given)) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

export type GatewayRequest =
  | { readonly kind: "register"; readonly token: string }
  | {
    readonly kind: "connect";
    readonly token: string;
    readonly host: string;
    readonly port: number;
  };

export function parseGatewayRequest(line: string): GatewayRequest | undefined {
  const [verb, token, target, ...extra] = line.split(" ");
  if (token === undefined || extra.length > 0 || !TOKEN.test(token)) {
    return undefined;
  }
  if (verb === "register" && target === undefined) {
    return { kind: "register", token };
  }
  if (verb !== "connect" || target === undefined) return undefined;
  const split = target.lastIndexOf(":");
  const host = target.slice(0, split);
  const port = Number(target.slice(split + 1));
  if (split <= 0 || !isCheckHost(host) || port !== CHECK_HOST_PORT) {
    return undefined;
  }
  return { kind: "connect", token, host, port };
}

export type GatewayState = { token: string | undefined };

export type GatewayJoin = (
  client: Socket,
  upstream: Socket,
  rest: Buffer,
) => void;

export function serveGatewayClient(
  state: GatewayState,
  client: Socket,
  initial: Buffer,
  join: GatewayJoin,
  dial: GatewayDial = dialPublicHost,
): void {
  let buffered = initial;
  const onData = (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    inspect();
  };
  const inspect = () => {
    const end = buffered.indexOf(NEWLINE);
    if (end < 0) {
      if (buffered.length > MAX_COMMAND_BYTES) client.destroy();
      return;
    }
    client.off("data", onData);
    client.pause();
    const request = parseGatewayRequest(
      buffered.subarray(0, end).toString("utf8"),
    );
    const rest = buffered.subarray(end + 1);
    if (request === undefined) {
      client.destroy();
      return;
    }
    if (request.kind === "register") {
      if (state.token !== undefined) {
        client.destroy();
        return;
      }
      state.token = request.token;
      client.end("ok\n");
      return;
    }
    if (!tokensMatch(state.token, request.token)) {
      client.destroy();
      return;
    }
    dial(request.host, request.port).then(
      (upstream) => join(client, upstream, rest),
      () => client.destroy(),
    );
  };
  client.on("data", onData);
  client.resume();
  inspect();
}

function connectToGateway(): Socket | undefined {
  try {
    return connect({
      host: EGRESS_GATEWAY_ADDRESS,
      port: EGRESS_GATEWAY_PORT,
    });
  } catch {
    return undefined;
  }
}

export function registerWithGateway(token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connectToGateway();
    if (socket === undefined) {
      resolve(false);
      return;
    }
    let reply = "";
    const settle = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(5_000, () => settle(false));
    socket.on("connect", () => socket.write(`register ${token}\n`));
    socket.on("data", (chunk) => reply += chunk);
    socket.on("close", () => settle(reply === "ok\n"));
    socket.on("error", () => settle(false));
  });
}

export function dialThroughGateway(
  token: string,
  host: string,
  port: number,
): Promise<Socket> {
  const socket = connectToGateway();
  if (socket === undefined) {
    return Promise.reject(new Error("GATEWAY_UNREACHABLE"));
  }
  socket.on(
    "connect",
    () => socket.write(`connect ${token} ${host}:${port}\n`),
  );
  return Promise.resolve(socket);
}
