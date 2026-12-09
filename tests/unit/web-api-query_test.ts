import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { BakeryApiClient } from "../../apps/web/src/api/client.ts";
import { protectedQueryKey } from "../../apps/web/src/app/query-scope.ts";
import {
  agentDefaultOptionsQueryOptions,
  artifactVersionsQueryOptions,
  readAllPages,
  readinessQueryOptions,
  runControlCapabilitiesQueryOptions,
  runQueryOptions,
  runsListQueryOptions,
  runStepsListQueryOptions,
  syncQueryOptions,
  tasksListQueryOptions,
  tasksPagesQueryOptions,
} from "../../apps/web/src/api/query.ts";

const client: Pick<
  BakeryApiClient,
  | "readiness"
  | "listTasks"
  | "listRuns"
  | "getRun"
  | "getRunControlCapabilities"
  | "listRunSteps"
  | "sync"
  | "listApplications"
  | "createApplication"
  | "listRepositories"
  | "getRepository"
  | "createRepository"
  | "updateRepository"
  | "listRepositoryProfiles"
  | "createRepositoryProfile"
> = {
  readiness: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listTasks: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listRuns: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  getRun: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  getRunControlCapabilities: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listRunSteps: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  sync: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listApplications: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  createApplication: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listRepositories: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  getRepository: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  createRepository: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  updateRepository: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  listRepositoryProfiles: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
  createRepositoryProfile: () =>
    Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    }),
};

test("public readiness and protected resource keys stay in separate scopes", () => {
  assertEquals([...readinessQueryOptions(client).queryKey], [
    "public",
    "health",
    "ready",
  ]);
  assertEquals(
    [
      ...protectedQueryKey(
        { sessionGeneration: 7, organizationId: "organization-a" },
        "tasks.list",
        { cursor: null, limit: 25 },
      ),
    ],
    [
      "protected",
      7,
      "organization-a",
      "tasks.list",
      { cursor: null, limit: 25 },
    ],
  );
  assertEquals(
    [
      ...tasksListQueryOptions(
        client,
        { sessionGeneration: 0, organizationId: null },
      ).queryKey,
    ],
    [
      "protected",
      0,
      "none",
      "tasks.list",
      {
        cursor: null,
        limit: null,
        status: null,
        repositoryId: null,
        search: null,
        view: null,
        creator: null,
      },
    ],
  );
});

test("scoped run query keys include every input and authority", () => {
  const scope = { sessionGeneration: 8, organizationId: "org-a" };
  assertEquals(
    [
      ...runsListQueryOptions(client, scope, "task-a", {
        cursor: "c",
        limit: 10,
      }).queryKey,
    ],
    ["protected", 8, "org-a", "runs.list", {
      taskId: "task-a",
      cursor: "c",
      limit: 10,
    }],
  );
  assertEquals(
    [...runQueryOptions(client, scope, "run-a").queryKey],
    ["protected", 8, "org-a", "runs.get", { runId: "run-a" }],
  );
  assertEquals(
    [...runControlCapabilitiesQueryOptions(client, scope, "run-a").queryKey],
    ["protected", 8, "org-a", "runs.controlCapabilities", { runId: "run-a" }],
  );
  assertEquals(
    [
      ...runStepsListQueryOptions(client, scope, "run-a", {
        cursor: "c",
        limit: 10,
      }).queryKey,
    ],
    ["protected", 8, "org-a", "runSteps.list", {
      runId: "run-a",
      cursor: "c",
      limit: 10,
    }],
  );
  assertEquals(
    [
      ...syncQueryOptions(client, scope, {
        scopeType: "task",
        scopeId: "task-a",
        after: "c",
        limit: 10,
      }).queryKey,
    ],
    ["protected", 8, "org-a", "sync.snapshot", {
      scopeType: "task",
      scopeId: "task-a",
      after: "c",
      limit: 10,
    }],
  );
  assertEquals(
    runsListQueryOptions(client, { ...scope, sessionGeneration: 9 }, "task-a")
      .queryKey[1],
    9,
  );
  assertEquals(
    runQueryOptions(client, { ...scope, organizationId: "org-b" }, "run-a")
      .queryKey[2],
    "org-b",
  );
});

test("scoped run queries forward the signal and reject missing scope", async () => {
  const signal = new AbortController().signal;
  let receivedSignal: AbortSignal | undefined;
  const scopedClient = {
    ...client,
    listRuns: (options: Parameters<BakeryApiClient["listRuns"]>[0]) => {
      receivedSignal = options.signal;
      return Promise.resolve({
        ok: false as const,
        error: { kind: "network" as const },
      });
    },
  } satisfies Pick<BakeryApiClient, "listRuns">;
  const query = runsListQueryOptions(
    scopedClient,
    { sessionGeneration: 1, organizationId: "org-a" },
    "task-a",
  );
  if (typeof query.queryFn !== "function") throw new Error("missing query fn");
  await Promise.resolve().then(() => query.queryFn!({ signal } as never))
    .catch(() => {});
  assertEquals(receivedSignal, signal);
  const unscopedQuery = runsListQueryOptions(
    client,
    { sessionGeneration: 1, organizationId: null },
    "task-a",
  );
  if (typeof unscopedQuery.queryFn !== "function") {
    throw new Error("missing unscoped query fn");
  }
  let failure: unknown;
  try {
    await Promise.resolve().then(() =>
      unscopedQuery.queryFn!({ signal } as never)
    );
  } catch (error) {
    failure = error;
  }
  assertEquals(failure, { kind: "invalid-response", status: 0 });
  assertEquals(unscopedQuery.enabled, false);
  assertEquals(
    runQueryOptions(
      client,
      { sessionGeneration: 1, organizationId: null },
      "run-a",
    ).enabled,
    false,
  );
  assertEquals(
    runStepsListQueryOptions(client, {
      sessionGeneration: 1,
      organizationId: null,
    }, "run-a").enabled,
    false,
  );
  assertEquals(
    runControlCapabilitiesQueryOptions(client, {
      sessionGeneration: 1,
      organizationId: null,
    }, "run-a").enabled,
    false,
  );
  assertEquals(
    syncQueryOptions(client, { sessionGeneration: 1, organizationId: null }, {
      scopeType: "task",
      scopeId: "task-a",
    }).enabled,
    false,
  );
});

test("all run query options forward signals and retry only network once", async () => {
  const signal = new AbortController().signal;
  const scope = { sessionGeneration: 1, organizationId: "org-a" };
  const receivedSignals: AbortSignal[] = [];
  const record = (received: AbortSignal | undefined) => {
    if (!received) throw new Error("missing forwarded signal");
    receivedSignals.push(received);
    return Promise.resolve({
      ok: false as const,
      error: { kind: "network" as const },
    });
  };
  const queries = [
    runsListQueryOptions(
      {
        ...client,
        listRuns: (options) => record(options.signal),
      },
      scope,
      "task-a",
    ),
    runQueryOptions(
      { ...client, getRun: (options) => record(options.signal) },
      scope,
      "run-a",
    ),
    runStepsListQueryOptions(
      {
        ...client,
        listRunSteps: (options) => record(options.signal),
      },
      scope,
      "run-a",
    ),
    runControlCapabilitiesQueryOptions(
      {
        ...client,
        getRunControlCapabilities: (options) => record(options.signal),
      },
      scope,
      "run-a",
    ),
    syncQueryOptions(
      { ...client, sync: (options) => record(options.signal) },
      scope,
      {
        scopeType: "task",
        scopeId: "task-a",
      },
    ),
  ];

  for (const query of queries) {
    if (typeof query.queryFn !== "function") {
      throw new Error("missing query fn");
    }
    await Promise.resolve().then(() => query.queryFn!({ signal } as never))
      .catch(() => {});
    if (typeof query.retry !== "function") {
      throw new Error("missing retry predicate");
    }
    assertEquals(query.retry(0, { kind: "network" }), true);
    assertEquals(query.retry(1, { kind: "network" }), false);
    assertEquals(query.retry(0, { kind: "problem" } as never), false);
    assertEquals(query.retry(0, { kind: "unexpected" } as never), false);
  }
  assertEquals(receivedSignals, [signal, signal, signal, signal, signal]);
});

test("task filter keys isolate pages and every authority generation", () => {
  const scope = { sessionGeneration: 3, organizationId: "org-a" };
  const input = {
    status: "draft" as const,
    repositoryId: "repo",
    search: "%_",
    view: "done" as const,
    creator: "me" as const,
    cursor: "next",
    limit: 25,
  };
  const key = tasksListQueryOptions(client, scope, input).queryKey;
  assertEquals([...key], ["protected", 3, "org-a", "tasks.list", input]);
  for (
    const changed of [
      { ...input, search: "other" },
      { ...input, repositoryId: "other" },
      { ...input, status: "blocked" as const },
      { ...input, view: "working" as const },
      { ...input, creator: undefined },
      { ...input, cursor: undefined },
    ]
  ) {
    assertEquals(
      JSON.stringify(tasksListQueryOptions(client, scope, changed).queryKey) ===
        JSON.stringify(key),
      false,
    );
  }
  assertEquals(
    tasksListQueryOptions(client, { ...scope, sessionGeneration: 4 })
      .queryKey[1],
    4,
  );
  assertEquals(
    tasksListQueryOptions(client, { ...scope, organizationId: "org-b" })
      .queryKey[2],
    "org-b",
  );
});

test("task pages keep their own key and continue from the server cursor", () => {
  const scope = { sessionGeneration: 3, organizationId: "org-a" };
  const input = { view: "done" as const, limit: 25 };
  const options = tasksPagesQueryOptions(client, scope, input);
  assertEquals(
    JSON.stringify(options.queryKey) ===
      JSON.stringify(tasksListQueryOptions(client, scope, input).queryKey),
    false,
  );
  assertEquals(options.queryKey.slice(0, 4), [
    "protected",
    3,
    "org-a",
    "tasks.list",
  ]);
  assertEquals(options.initialPageParam, null);
  assertEquals(
    options.getNextPageParam(
      { items: [], nextCursor: "next" },
      [],
      null,
      [],
    ),
    "next",
  );
});

test("readAllPages joins every page and ends on a null cursor", async () => {
  const pages: Record<string, { items: string[]; nextCursor: string | null }> =
    {
      first: { items: ["a", "b"], nextCursor: "second" },
      second: { items: ["c"], nextCursor: "third" },
      third: { items: ["d"], nextCursor: null },
    };
  const asked: (string | undefined)[] = [];
  const all = await readAllPages((cursor) => {
    asked.push(cursor);
    return Promise.resolve({
      ok: true as const,
      data: pages[cursor ?? "first"]!,
    });
  });
  assertEquals(all.items, ["a", "b", "c", "d"]);
  assertEquals(all.nextCursor, null);
  assertEquals(asked, [undefined, "second", "third"]);
});

test("readAllPages keeps the cursor still owed when its bound cuts the read short", async () => {
  let reads = 0;
  const all = await readAllPages(() => {
    reads += 1;
    return Promise.resolve({
      ok: true as const,
      data: { items: [reads], nextCursor: `cursor-${reads}` },
    });
  });
  assertEquals(reads, 50);
  assertEquals(all.items.length, 50);
  assertEquals(all.nextCursor, "cursor-50");
});

test("the app's artifact versions query keeps current versions only", async () => {
  const listed = [
    { id: "v-current", publicationStatus: "current" },
    { id: "v-legacy" },
    { id: "v-staged", publicationStatus: "staged" },
    { id: "v-refused", publicationStatus: "refused" },
  ];
  const versionsClient = {
    listArtifactVersions: () =>
      Promise.resolve({
        ok: true as const,
        data: { items: listed, nextCursor: "next" },
      }),
  } as unknown as Pick<BakeryApiClient, "listArtifactVersions">;
  const query = artifactVersionsQueryOptions(
    versionsClient,
    { sessionGeneration: 1, organizationId: "org-a" },
    "artifact-a",
  );
  if (typeof query.queryFn !== "function") throw new Error("missing query fn");
  const page = await query.queryFn(
    { signal: new AbortController().signal } as never,
  );
  assertEquals(page.items.map((item) => item.id), ["v-current", "v-legacy"]);
  assertEquals(page.nextCursor, "next");
});

test("the default agent picker reads every page of agents", async () => {
  const cursors: (string | undefined)[] = [];
  const query = agentDefaultOptionsQueryOptions(
    {
      agentDefaults: {
        listOptions: ({ cursor }: { cursor?: string }) => {
          cursors.push(cursor);
          return Promise.resolve({
            ok: true as const,
            data: {
              items: [{ agentId: cursor ?? "first" }],
              nextCursor: cursor === undefined ? "second" : null,
            },
          });
        },
      },
    } as unknown as Pick<BakeryApiClient, "agentDefaults">,
    { sessionGeneration: 1, organizationId: "org-a" },
  );
  if (typeof query.queryFn !== "function") throw new Error("missing query fn");
  const items = await query.queryFn(
    { signal: new AbortController().signal } as never,
  );
  assertEquals(items.items.map((item) => item.agentId), ["first", "second"]);
  assertEquals(cursors, [undefined, "second"]);
});
