import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  ACTIONS_PERMISSIONS,
  createFailingRunContextReader,
} from "../../apps/server/src/modules/delivery/failing-run-context.ts";
import { FAILING_CONTEXT_TOTAL_BYTES } from "../../apps/server/src/modules/integrations/providers/github/failing-actions-context.ts";
import { GitHubReadFailure } from "../../apps/server/src/modules/integrations/github-transport.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const TASK = "00000000-0000-4000-8000-000000000002";
const REPO = "00000000-0000-4000-8000-000000000003";
const CONNECTION = "00000000-0000-4000-8000-000000000004";
const RUN_ID = "00000000-0000-4000-8000-000000000005";
const URL_OWN = "https://github.com/adyton/bakery/actions/runs/777";
const URL_OTHER = "https://github.com/other/thing/actions/runs/888";

const LOG = [
  "2026-12-20T01:00:00.0000000Z ##[group]Run tests",
  "2026-12-20T01:00:00.0000000Z not ok 1 - nightly sync",
  "2026-12-20T01:00:00.0000000Z ##[error]Process completed with exit code 1.",
].join("\n");

type Options = {
  description: string;
  mint?: "token" | "refused";
  jobs?: "fail" | "ok";
  logs?: "read" | "permission_refused" | "throws";
  failingJobs?: number;
  log?: string;
};

function setup(options: Options) {
  const forgotten: string[] = [];
  const mints: unknown[] = [];
  const logCalls: unknown[] = [];
  const query = (sql: string) => {
    let rows: unknown[] = [];
    if (sql.includes("integration_app_registrations")) {
      rows = [{
        registrationId: "reg",
        appId: "1",
        clientId: "c",
        clientSecretId: "cs",
        clientRevision: 1,
        clientKeyId: "k",
        clientCiphertext: new Uint8Array(),
        clientNonce: new Uint8Array(),
        keySecretId: "ks",
        keyRevision: 1,
        keyKeyId: "k",
        keyCiphertext: new Uint8Array(),
        keyNonce: new Uint8Array(),
      }];
    } else if (sql.includes("run.organization_id")) {
      rows = [{
        organization_id: ORG,
        task_id: TASK,
        repository_id: REPO,
        title: "Nightly red",
        description: options.description,
      }];
    } else if (sql.includes("as connection_id") && sql.includes("where")) {
      rows = sql.includes("from bakery.tasks as task")
        ? [{
          connection_id: CONNECTION,
          installation_id: "inst",
          installation_external_id: "42",
          registration_id: "reg",
          resource_id: "res",
          resource_external_id: "99",
          display_name: "adyton/bakery",
          connection_status: "enabled",
          installation_status: "enabled",
        }]
        : [{ connection_id: CONNECTION }];
    } else if (sql.includes("select id from bakery.repositories")) {
      rows = [{ id: REPO }];
    } else if (sql.includes("select id from bakery.workflow_runs")) {
      rows = [{ id: RUN_ID }];
    }
    return Promise.resolve({ rows, rowCount: rows.length });
  };
  const database = {
    connect: () => Promise.resolve({ query, release: () => {} }),
    query,
  };
  const registration = {
    database,
    broker: {
      generation: () => 1,
      token: (target: unknown) => {
        mints.push(target);
        return Promise.resolve(
          options.mint === "refused"
            ? { kind: "refused" as const }
            : { kind: "minted" as const, token: "tok" },
        );
      },
      forget: (_connectionId: string, token: string) => {
        forgotten.push(token);
      },
    },
    github: {
      listActionsRunJobs: () => {
        if (options.jobs === "fail") {
          return Promise.reject(new GitHubReadFailure("rejected", null));
        }
        const count = options.failingJobs ?? 1;
        return Promise.resolve({
          jobs: Array.from({ length: count }, (_, index) => ({
            id: 11 + index,
            name: index === 0 ? "unit" : `unit-${index}`,
            status: "completed",
            conclusion: "failure",
            steps: [{ number: 1, name: "Run tests", conclusion: "failure" }],
          })),
          hasNext: false,
          totalCount: count,
        });
      },
      readActionsJobLogs: (request: unknown) => {
        logCalls.push(request);
        if (options.logs === "throws") {
          return Promise.reject(new Error("boom"));
        }
        return Promise.resolve(
          options.logs === "permission_refused"
            ? { kind: "permission_refused" as const }
            : {
              kind: "read" as const,
              text: options.log ?? LOG,
              droppedBytes: 0,
            },
        );
      },
    },
  };
  const read = createFailingRunContextReader(registration as never);
  return { read: () => read({ runId: RUN_ID }), forgotten, mints, logCalls };
}

test("a task that links no run reads nothing", async () => {
  const { read, mints } = setup({ description: "It is red." });
  assertEquals(await read(), undefined);
  assertEquals(mints.length, 0);
});

test("a link to another repository is not read and mints no token", async () => {
  const { read, mints, logCalls } = setup({ description: URL_OTHER });
  assertEquals(await read(), undefined);
  assertEquals(mints.length, 0);
  assertEquals(logCalls.length, 0);
});

test("a refused token mint says the permission was refused", async () => {
  const { read, logCalls } = setup({ description: URL_OWN, mint: "refused" });
  const text = await read();
  assert(text !== undefined);
  assert(text.includes("adyton/bakery#777"));
  assert(text.includes("refused the Actions read permission"));
  assertEquals(logCalls.length, 0);
});

test("a refused log read says so and forgets the token", async () => {
  const { read, forgotten } = setup({
    description: URL_OWN,
    logs: "permission_refused",
  });
  const text = await read();
  assert(text !== undefined);
  assert(text.includes("does not have the Actions read permission"));
  assertEquals(forgotten, ["tok"]);
});

test("a failed log read becomes an unread statement", async () => {
  const { read, forgotten } = setup({ description: URL_OWN, logs: "throws" });
  const text = await read();
  assert(text !== undefined);
  assert(text.includes("adyton/bakery#777"));
  assert(text.includes("the logs could not be read"));
  assertEquals(forgotten, []);
});

test("a successful read returns the failing job and its lines", async () => {
  const { read, mints, forgotten } = setup({
    description: `${URL_OTHER} and ${URL_OWN}`,
  });
  const text = await read();
  assert(text !== undefined);
  assert(text.includes("Failing job: unit"));
  assert(text.includes("not ok 1 - nightly sync"));
  assert(!text.includes("other/thing"));
  assertEquals(mints.length, 1);
  assertEquals(
    (mints[0] as { permissions: unknown }).permissions,
    ACTIONS_PERMISSIONS,
  );
  assertEquals(forgotten, []);
});

test("two linked runs share one log budget instead of each taking it", async () => {
  const bigLog = [
    "2026-12-20T01:00:00.0000000Z ##[group]Run tests",
    ...Array.from(
      { length: 4000 },
      (_, index) =>
        `2026-12-20T01:00:00.0000000Z not ok ${index} - nightly sync`,
    ),
    "2026-12-20T01:00:00.0000000Z ##[error]Process completed with exit code 1.",
  ].join("\n");
  const { read, logCalls } = setup({
    description:
      `${URL_OWN} and https://github.com/adyton/bakery/actions/runs/778`,
    failingJobs: 5,
    log: bigLog,
  });
  const text = await read();
  assert(text !== undefined);
  assertEquals(logCalls.length, 10);
  assert(text.includes("adyton/bakery#778"));
  const bytes = new TextEncoder().encode(text).length;
  assert(
    bytes < FAILING_CONTEXT_TOTAL_BYTES + 8 * 1024,
    `expected about ${FAILING_CONTEXT_TOTAL_BYTES} bytes in total, got ${bytes}`,
  );
});
