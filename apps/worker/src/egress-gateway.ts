import { randomBytes } from "node:crypto";
import { sameSecret } from "./same-secret.ts";
import dns from "node:dns";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { CHECK_HOST_PORT, isCheckHost } from "./check-hosts.ts";

export const EGRESS_GATEWAY_ADDRESS = "127.77.255.254";
export const EGRESS_GATEWAY_PORT = 7443;
export const EGRESS_GATEWAY_KEY =
  `${EGRESS_GATEWAY_ADDRESS}:${EGRESS_GATEWAY_PORT}`;

export const GATEWAY_DIAL_TIMEOUT_MS = 10_000;
export const GATEWAY_REPLY_TIMEOUT_MS = 10_000;
export const GATEWAY_IDLE_MS = 300_000;
export const GATEWAY_MAX_OPEN = 64;
export const GATEWAY_BUSY_REPLY = "busy";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_COMMAND_BYTES = 400;
const MAX_REPLY_BYTES = 16;
const NEWLINE = 10;

const NON_PUBLIC = (() => {
  const list = new BlockList();
  for (
    const [network, prefix] of [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["192.88.99.0", 24],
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
      ["::", 96],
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

const MAPPED_IPV4 = (() => {
  const list = new BlockList();
  list.addSubnet("::ffff:0:0", 96, "ipv6");
  return list;
})();

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 4) return !NON_PUBLIC.check(address, "ipv4");
  return !MAPPED_IPV4.check(address, "ipv6") &&
    !NON_PUBLIC.check(address, "ipv6");
}

export type GatewayDial = (host: string, port: number) => Promise<Socket>;

export type GatewayResolve = (
  host: string,
) => Promise<{ address: string; family: number }[]>;

const resolveHost: GatewayResolve = (host) =>
  dns.promises.lookup(host, { all: true, verbatim: true });

export type GatewayConnector = (options: {
  host: string;
  port: number;
}) => Socket;

function settleWithin<T>(
  pending: Promise<T>,
  timeoutMs: number,
  code: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(code)), timeoutMs);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function connectWithin(
  host: string,
  port: number,
  timeoutMs: number,
  connector: GatewayConnector = connect,
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = connector({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("GATEWAY_CONNECT_TIMEOUT"));
    }, timeoutMs);
    socket.on("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

export async function dialPublicHost(
  host: string,
  port: number,
  resolve: GatewayResolve = resolveHost,
  timeoutMs: number = GATEWAY_DIAL_TIMEOUT_MS,
  connector: GatewayConnector = connect,
): Promise<Socket> {
  const addresses = await settleWithin(
    resolve(host),
    timeoutMs,
    "GATEWAY_RESOLVE_TIMEOUT",
  );
  if (
    addresses.length === 0 ||
    !addresses.every((entry) => isPublicAddress(entry.address))
  ) {
    throw new Error("GATEWAY_TARGET_NOT_PUBLIC");
  }
  const ordered = [...addresses].sort((a, b) => a.family - b.family);
  return connectWithin(ordered[0]!.address, port, timeoutMs, connector);
}

export function newGatewayToken(): string {
  return randomBytes(32).toString("base64url");
}

export const newGatewayNonce = newGatewayToken;

function secretsMatch(expected: string | undefined, given: string): boolean {
  if (expected === undefined || !TOKEN.test(given)) return false;
  return sameSecret(given, expected);
}

export type GatewayRequest =
  | {
    readonly kind: "register";
    readonly nonce: string;
    readonly token: string;
  }
  | {
    readonly kind: "connect";
    readonly token: string;
    readonly host: string;
    readonly port: number;
  };

export function parseGatewayRequest(line: string): GatewayRequest | undefined {
  const [verb, first, second, ...extra] = line.split(" ");
  if (first === undefined || extra.length > 0 || !TOKEN.test(first)) {
    return undefined;
  }
  if (verb === "register") {
    return second !== undefined && TOKEN.test(second)
      ? { kind: "register", nonce: first, token: second }
      : undefined;
  }
  if (verb !== "connect" || second === undefined) return undefined;
  const split = second.lastIndexOf(":");
  const host = second.slice(0, split);
  const port = Number(second.slice(split + 1));
  if (split <= 0 || !isCheckHost(host) || port !== CHECK_HOST_PORT) {
    return undefined;
  }
  return { kind: "connect", token: first, host, port };
}

export type GatewayState = {
  nonce: string | undefined;
  token: string | undefined;
  open: number;
};

export function newGatewayState(nonce?: string): GatewayState {
  return { nonce, token: undefined, open: 0 };
}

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
  maxOpen: number = GATEWAY_MAX_OPEN,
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
      if (!secretsMatch(state.nonce, request.nonce)) {
        client.destroy();
        return;
      }
      state.token = request.token;
      client.end("ok\n");
      return;
    }
    if (!secretsMatch(state.token, request.token)) {
      client.destroy();
      return;
    }
    if (state.open >= maxOpen) {
      console.warn(
        `egress gateway: refused a connection to ${request.host}:${request.port} because ${state.open} of ${maxOpen} connections are open`,
      );
      client.end(`${GATEWAY_BUSY_REPLY}\n`);
      return;
    }
    state.open += 1;
    client.once("close", () => {
      state.open -= 1;
    });
    dial(request.host, request.port).then(
      (upstream) => {
        if (client.destroyed) {
          upstream.destroy();
          return;
        }
        client.write("ok\n");
        join(client, upstream, rest);
      },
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

export function registerWithGateway(
  token: string,
  nonce: string | undefined,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = nonce === undefined ? undefined : connectToGateway();
    if (socket === undefined) {
      resolve(false);
      return;
    }
    let reply = "";
    const settle = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(GATEWAY_REPLY_TIMEOUT_MS, () => settle(false));
    socket.on("connect", () => socket.write(`register ${nonce} ${token}\n`));
    socket.on("data", (chunk) => reply += chunk);
    socket.on("close", () => settle(reply === "ok\n"));
    socket.on("error", () => settle(false));
  });
}

export function dialThroughGateway(
  token: string,
  host: string,
  port: number,
  timeoutMs: number = GATEWAY_REPLY_TIMEOUT_MS,
  open: () => Socket | undefined = connectToGateway,
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const socket = open();
    if (socket === undefined) {
      reject(new Error("GATEWAY_UNREACHABLE"));
      return;
    }
    let buffered = Buffer.alloc(0);
    let settled = false;
    const fail = (code: string) => {
      clearTimeout(timer);
      socket.destroy();
      if (settled) return;
      settled = true;
      reject(new Error(code));
    };
    const timer = setTimeout(() => fail("GATEWAY_REPLY_TIMEOUT"), timeoutMs);
    const onData = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf(NEWLINE);
      if (end < 0) {
        if (buffered.length > MAX_REPLY_BYTES) fail("GATEWAY_REFUSED");
        return;
      }
      const reply = buffered.subarray(0, end).toString("utf8");
      if (reply !== "ok") {
        fail(reply === GATEWAY_BUSY_REPLY ? "GATEWAY_BUSY" : "GATEWAY_REFUSED");
        return;
      }
      clearTimeout(timer);
      socket.off("data", onData);
      socket.pause();
      const rest = buffered.subarray(end + 1);
      if (rest.length > 0) socket.unshift(rest);
      settled = true;
      resolve(socket);
    };
    socket.on(
      "connect",
      () => socket.write(`connect ${token} ${host}:${port}\n`),
    );
    socket.on("data", onData);
    socket.on("close", () => fail("GATEWAY_CLOSED"));
    socket.on("error", () => fail("GATEWAY_UNREACHABLE"));
  });
}
