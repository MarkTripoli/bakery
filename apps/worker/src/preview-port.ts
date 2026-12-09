import { readdir, readFile, readlink } from "node:fs/promises";
import { connect } from "node:net";

const LOCAL_URL =
  /(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(?![0-9])/g;
const SOCKET_LINK = /^socket:\[(\d+)\]$/;
const LISTEN_STATE = "0A";
const FIRST_USER_PORT = 1024;
const LAST_PORT = 65535;
const CONNECT_TIMEOUT_MS = 1000;

function usable(port: number): boolean {
  return Number.isInteger(port) && port >= FIRST_USER_PORT && port <= LAST_PORT;
}

export function portsNamedInLog(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(LOCAL_URL)) {
    const port = Number(match[1]);
    if (usable(port) && !found.includes(port)) found.push(port);
  }
  return found;
}

export function sessionOfStat(stat: string): number | undefined {
  const close = stat.lastIndexOf(")");
  if (close < 0) return undefined;
  const session = Number(stat.slice(close + 2).split(" ")[3]);
  return Number.isInteger(session) ? session : undefined;
}

export function listeningInodes(
  table: string,
  inodes: ReadonlySet<string>,
): number[] {
  const ports: number[] = [];
  for (const line of table.split("\n").slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns[3] !== LISTEN_STATE || !inodes.has(columns[9] ?? "")) continue;
    const port = Number.parseInt(columns[1]?.split(":")[1] ?? "", 16);
    if (usable(port) && !ports.includes(port)) ports.push(port);
  }
  return ports;
}

async function socketInodesOfSession(session: number): Promise<Set<string>> {
  const inodes = new Set<string>();
  let entries: string[];
  try {
    entries = await readdir("/proc");
  } catch {
    return inodes;
  }
  for (const entry of entries) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const stat = await readFile(`/proc/${entry}/stat`, "utf8");
      if (sessionOfStat(stat) !== session) continue;
      for (const descriptor of await readdir(`/proc/${entry}/fd`)) {
        const link = SOCKET_LINK.exec(
          await readlink(`/proc/${entry}/fd/${descriptor}`).catch(() => ""),
        );
        if (link) inodes.add(link[1]!);
      }
    } catch {
      continue;
    }
  }
  return inodes;
}

export async function listeningPortsOfSession(
  session: number,
): Promise<number[]> {
  const inodes = await socketInodesOfSession(session);
  if (inodes.size === 0) return [];
  const ports: number[] = [];
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const text = await readFile(table, "utf8").catch(() => "");
    for (const port of listeningInodes(text, inodes)) {
      if (!ports.includes(port)) ports.push(port);
    }
  }
  return ports.sort((a, b) => a - b);
}

export function acceptsConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "localhost", port });
    const done = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
