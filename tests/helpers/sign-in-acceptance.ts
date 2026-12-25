import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { inspect } from "node:util";
import { WorkerApiClient } from "../../apps/worker/src/client.ts";
import { SCRIPT_EXECUTABLE } from "../../apps/worker/src/script-executable.ts";
import {
  SignInAttempts,
  type SignInAttemptsOptions,
} from "../../apps/worker/src/sign-in-attempts.ts";
import type { SignInCodeEnvelope } from "../../packages/contracts/src/sign-in-code.ts";
import { authTestOrigin } from "./auth.ts";
import type { FakeSignInLogin } from "./fake-sign-in-login.ts";
import { readSignIn, type SignInMachine } from "./remote-sign-in.ts";
import type { WorkerScope } from "./worker-execution.ts";
import type { withWorkerFixture } from "./worker-execution/scenarios.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

export const NOT_LINUX = process.platform !== "linux";
export const NO_SCRIPT = NOT_LINUX || !existsSync(SCRIPT_EXECUTABLE);

const WAIT_MS = 20_000;
const POLL_MS = 100;

export async function until<T>(
  read: () => T | undefined | Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error("timed out");
}

export function recordTraffic(fixture: Fixture) {
  const exchanges: string[] = [];
  const fetch = async (request: Request) => {
    const sent = await request.clone().text();
    const response = await fixture.app.fetch(request);
    const received = await response.clone().text();
    exchanges.push(
      [request.method, request.url, sent, response.status, received].join(" "),
    );
    return response;
  };
  const tapped: Fixture = {
    ...fixture,
    app: Object.assign(Object.create(fixture.app), { fetch }),
  };
  return { fixture: tapped, exchanges };
}

export function machineWorker(
  fixture: Fixture,
  machine: SignInMachine,
  fake: FakeSignInLogin,
  options: Partial<SignInAttemptsOptions> = {},
) {
  let connected = true;
  const client = new WorkerApiClient({
    baseUrl: authTestOrigin,
    credential: machine.worker.credential,
    retryWindowMs: 0,
    fetcher: async (input, init) => {
      if (!connected) throw new TypeError("connection lost");
      return await fixture.app.fetch(new Request(input, init));
    },
  });
  const attempts = new SignInAttempts({
    stateDir: fake.stateDir,
    server: client,
    folders: {
      sync: () => Promise.resolve(false),
      targetFor: () => fake.target,
    },
    pollMs: POLL_MS,
    ...options,
  });
  return {
    start: () => attempts.start(),
    stop: () => attempts.stop(),
    disconnect: () => {
      connected = false;
    },
    reconnect: () => {
      connected = true;
    },
  };
}

export type ShownSignIn = {
  state: string;
  reason?: string;
  link?: string;
  codeNeeded?: boolean;
  workerPublicKey?: string;
  deviceCodeEnvelope?: SignInCodeEnvelope;
};

async function signInRead(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
  scope?: WorkerScope,
) {
  const response = await readSignIn(fixture, machine, authAttemptId, scope);
  return await response.json() as ShownSignIn;
}

export function shownLink(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
) {
  return until(async () => {
    const shown = await signInRead(fixture, machine, authAttemptId);
    return shown.link === undefined ? undefined : shown;
  });
}

export function endedSignIn(
  fixture: Fixture,
  machine: SignInMachine,
  authAttemptId: string,
) {
  return until(async () => {
    const { state, reason } = await signInRead(fixture, machine, authAttemptId);
    return state === "pending" || state === "challenge_issued"
      ? undefined
      : [state, reason];
  });
}

export async function processAlive(pid: number): Promise<boolean> {
  if (pid <= 0) return false;
  const text = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  const state = text.slice(text.lastIndexOf(")") + 2).charAt(0);
  return text !== "" && state !== "Z" && state !== "X";
}

export function processGone(pid: number) {
  return until(async () => await processAlive(pid) ? undefined : true);
}

export function secretForms(secret: string): string[] {
  const bytes = Buffer.from(secret);
  return [
    secret,
    secret.replaceAll("-", ""),
    bytes.toString("hex"),
    bytes.toString("base64").replace(/=+$/, ""),
    bytes.toString("base64url"),
  ].map((form) => form.toLowerCase());
}

export function leakedForms(
  texts: readonly string[],
  needles: readonly string[],
): string[] {
  const haystack = texts.join("\n").toLowerCase();
  return needles.filter((needle) => haystack.includes(needle.toLowerCase()));
}

export async function tablesHolding(
  fixture: Fixture,
  needles: readonly string[],
): Promise<string[]> {
  const tables = await fixture.pgDatabase.query<
    { schema: string; name: string }
  >(
    `select table_schema as schema, table_name as name
       from information_schema.tables
      where table_type = 'BASE TABLE'
        and table_schema not in ('pg_catalog', 'information_schema')`,
  );
  const quoted = (identifier: string) =>
    `"${identifier.replaceAll('"', '""')}"`;
  const holding: string[] = [];
  for (const { schema, name } of tables.rows) {
    const found = await fixture.pgDatabase.query<{ count: number }>(
      `select count(*)::int as count
         from ${quoted(schema)}.${quoted(name)} as scanned_row
        where exists (
          select 1 from unnest($1::text[]) as needle
           where strpos(lower(scanned_row::text), needle) > 0
        )`,
      [needles.map((needle) => needle.toLowerCase())],
    );
    if ((found.rows[0]?.count ?? 0) > 0) holding.push(`${schema}.${name}`);
  }
  return holding;
}

export async function textsUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const texts = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return await textsUnder(path);
    return [entry.name, await readFile(path, "utf8")];
  }));
  return texts.flat();
}

export function captureLogs() {
  const lines: string[] = [];
  const restores: (() => void)[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[method];
    console[method] = (...values: unknown[]) => {
      lines.push(inspect(values, { depth: 8 }));
      original(...values);
    };
    restores.push(() => {
      console[method] = original;
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write;
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      lines.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString(),
      );
      return Reflect.apply(original, stream, [chunk, ...rest]);
    }) as typeof stream.write;
    restores.push(() => {
      stream.write = original;
    });
  }
  return {
    lines,
    restore: () => restores.forEach((restore) => restore()),
  };
}
