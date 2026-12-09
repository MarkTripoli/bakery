import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  committedScratch,
  stateWithCredentials,
} from "../helpers/deterministic-checks/runner-fixture.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import {
  createPreviewExecutor,
  PREVIEW_RUN_ACTION,
  type PreviewClient,
} from "../../apps/worker/src/preview-job.ts";
import { acceptsConnections } from "../../apps/worker/src/preview-port.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const SILENT_SERVER = [
  'const net = require("node:net");',
  "net.createServer((socket) => socket.end())",
  '  .listen(0, "127.0.0.1");',
].join(" ");

const inner: WorkerExecutor = {
  execute() {
    return Promise.resolve({ status: "completed", result: {} });
  },
};

test("a dev server that prints nothing is found by the port its process listens on", async () => {
  const scratch = await committedScratch({ "README.md": "preview\n" });
  const state = await stateWithCredentials();
  const stop = new AbortController();
  const registered: number[] = [];
  const reachable: boolean[] = [];
  const client: PreviewClient = {
    reportPreviewProgress: () =>
      Promise.resolve({ value: { status: "recorded" } }),
    openPreviewTunnel: () =>
      Promise.resolve({
        closed: new Promise<void>(() => undefined),
        close() {},
      }),
    async registerPreview(_attemptId, body) {
      registered.push(body.upstreamPort);
      reachable.push(await acceptsConnections(body.upstreamPort));
      stop.abort();
    },
  };
  const executor = createPreviewExecutor(inner, {
    repository: () => Promise.resolve(scratch.dir),
    stateDir: state.stateDir,
    client,
    limits: { portSearchMs: 20_000, pollMs: 100 },
  });
  const outcome = await executor.execute(
    {
      ...localAssignment(),
      action: PREVIEW_RUN_ACTION,
      input: {
        startId: crypto.randomUUID(),
        repositoryId: crypto.randomUUID(),
        revision: scratch.revision,
        command: `node -e '${SILENT_SERVER}; setInterval(() => {}, 1000)'`,
        port: null,
      },
    } as JobAssignment,
    stop.signal,
  );
  assertEquals(outcome.status, "canceled");
  assertEquals(registered.length, 1);
  assertEquals(reachable, [true]);
  assert(registered[0]! >= 1024);
  assertEquals(await acceptsConnections(registered[0]!), false);
});
