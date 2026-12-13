import { test } from "node:test";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";

const supervisor = "infra/inngest/supervise.sh";

function serviceBlock(compose: string, name: string): string {
  const services = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  return services.split(/^(?= {2}[a-z][a-z0-9-]*:\n)/m).find((block) =>
    block.startsWith(`  ${name}:\n`)
  ) ?? "";
}

const runListServerSource = `
const server = require("node:http").createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => body += chunk);
  request.on("end", () => {
    const edges = body.includes("STARTED_AT") ? process.argv[2] : process.argv[1];
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: { runs: { edges: JSON.parse(edges) } } }));
  });
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

async function runListServer(queued: unknown[], started: unknown[] = []) {
  const child = spawn(process.execPath, [
    "-e",
    runListServerSource,
    JSON.stringify(queued),
    JSON.stringify(started),
  ], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<number>((resolve) =>
    child.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim())))
  );
  return { port, close: () => child.kill("SIGKILL") };
}

async function startSupervisor(server: { port: number }) {
  const directory = await mkdtemp(join(tmpdir(), "inngest-supervisor-"));
  const fakeInngest = join(directory, "inngest");
  const pidFile = join(directory, "inngest.pid");
  await writeFile(
    fakeInngest,
    `#!/usr/bin/env bash\necho $$ > "${pidFile}"\nexec sleep 600\n`,
  );
  await chmod(fakeInngest, 0o755);
  const child = spawn("bash", [supervisor, "--port=8288"], {
    env: {
      PATH: process.env.PATH ?? "",
      BAKERY_INNGEST_BINARY: fakeInngest,
      BAKERY_INNGEST_LISTEN_PORT: String(server.port),
      BAKERY_INNGEST_PROBE_INTERVAL_SECONDS: "0.2",
      BAKERY_INNGEST_STRIKES_BEFORE_RESTART: "2",
      BAKERY_INNGEST_PROBE_TIMEOUT_SECONDS: "5",
      BAKERY_INNGEST_STOP_GRACE_SECONDS: "2",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => stderr += String(chunk));
  const exited = new Promise<number | null>((resolve) =>
    child.on("exit", (code) => resolve(code))
  );
  return {
    child,
    exited,
    stderr: () => stderr,
    inngestPid: async () => Number((await readFile(pidFile, "utf8")).trim()),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const within = <T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> =>
  Promise.race([
    promise,
    new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), ms)
    ),
  ]);

test("both compose files run inngest under the supervisor with port reuse", async () => {
  for (const file of ["infra/compose.yaml", "infra/production/compose.yaml"]) {
    const inngest = serviceBlock(await readFile(file, "utf8"), "inngest");
    assert(inngest.includes("exec bash /bakery/inngest-supervise.sh"), file);
    assert(!inngest.includes("exec inngest start"), file);
    assert(inngest.includes("restart: unless-stopped"), file);
    assert(/net\.ipv4\.tcp_tw_reuse: "1"/.test(inngest), file);
    assert(/net\.ipv4\.ip_local_port_range: "10000 65000"/.test(inngest), file);
    assert(
      /supervise\.sh:\/bakery\/inngest-supervise\.sh:ro/.test(inngest),
      file,
    );
  }
  const bootstrap = await readFile("scripts/deploy/bootstrap-host.sh", "utf8");
  assert(bootstrap.includes(
    '"$repo/infra/inngest/supervise.sh" /opt/bakery/production/inngest-supervise.sh',
  ));
});

test("a run left queued stops inngest so the container restarts", async () => {
  const server = await runListServer([{ node: { id: "stalled" } }]);
  const run = await startSupervisor(server);
  try {
    assertEquals(await within(run.exited, 15_000), 70, run.stderr());
    assert(!alive(await run.inngestPid()));
    assert(run.stderr().includes("the executor is not starting queued runs"));
  } finally {
    run.child.kill("SIGKILL");
    server.close();
    await run.cleanup();
  }
});

test("a queue backlog with runs still starting keeps inngest running", async () => {
  const server = await runListServer([{ node: { id: "waiting-its-turn" } }], [{
    node: { id: "just-started" },
  }]);
  const run = await startSupervisor(server);
  try {
    assertEquals(await within(run.exited, 2_000), "timeout", run.stderr());
    assert(alive(await run.inngestPid()));
    assert(!run.stderr().includes("strike"));
  } finally {
    run.child.kill("SIGKILL");
    server.close();
    await run.cleanup();
  }
});

test("a moving executor keeps running, and a stop reaches inngest", async () => {
  const server = await runListServer([]);
  const run = await startSupervisor(server);
  try {
    assertEquals(await within(run.exited, 2_000), "timeout", run.stderr());
    const pid = await run.inngestPid();
    assert(alive(pid));
    run.child.kill("SIGTERM");
    assertEquals(await within(run.exited, 10_000), 0, run.stderr());
    assert(!alive(pid));
  } finally {
    run.child.kill("SIGKILL");
    server.close();
    await run.cleanup();
  }
});
