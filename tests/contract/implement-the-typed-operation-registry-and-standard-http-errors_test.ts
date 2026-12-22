import { test } from "node:test";
import {
  type CatalogActionName,
  contractSchemas,
  generateContracts,
} from "../../packages/contracts/src/contracts.ts";
import { assertEquals } from "../helpers/assert.ts";
import { serveFetch } from "../helpers/fetch-server.ts";
import { z } from "zod";
import { createTaskActionRegistry } from "../../apps/server/src/task-actions.ts";
import { createApiRouter } from "../../packages/contracts/src/http.ts";
import { createExecutionRunControlApp } from "../../apps/server/src/modules/execution/control.ts";
import {
  ActionRegistry,
  HttpMethod,
} from "../../packages/contracts/src/action-registry.ts";
import { englishCatalog } from "../../packages/i18n/src/index.ts";
import transportSchemas from "../../packages/contracts/generated/transport-schemas.ts";

function app() {
  const registry = new ActionRegistry().register({
    name: "health.read" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/health",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.Task,
    policy: { type: "query", access: "Public" },
    handler: () => ({ leaked: "never" }) as never,
  });
  registry.register({
    name: "health.write" as CatalogActionName,
    method: HttpMethod.Post,
    path: "/v1/health",
    input: contractSchemas.TaskCreate,
    output: contractSchemas.Task,
    policy: { type: "command", access: "Public" },
    handler: () => ({}) as never,
  });
  return createApiRouter({
    registry,
    maxBodyBytes: 8,
    publicBaseUrl: "https://bakery.example",
  });
}
test("HTTP boundary rejects method, media, malformed and oversized requests", async () => {
  const server = app();
  for (
    const request of [
      new Request("http://test/v1/health", {
        method: "POST",
        body: "{}",
        headers: { "content-type": "text/plain" },
      }),
      new Request("http://test/v1/health", {
        method: "GET",
        headers: { "content-length": "99" },
      }),
    ]
  ) {
    const response = await server.fetch(request);
    assertEquals(
      response.headers.get("content-type"),
      "application/problem+json",
    );
    assertEquals(response.headers.get("x-content-type-options"), "nosniff");
  }
  const malformed = await server.fetch(
    new Request("http://test/v1/health", {
      method: "POST",
      body: "{",
      headers: { "content-type": "application/json" },
    }),
  );
  assertEquals((await malformed.json()).code, "MALFORMED_JSON");
});
test("HTTP accepts documented JSON media types with parameters", async () => {
  for (
    const contentType of [
      "APPLICATION/JSON; charset=utf-8",
      "application/merge-patch+json",
      "application/vnd.bakery+json; charset=utf-8",
    ]
  ) {
    const response = await app().fetch(
      new Request("http://test/v1/health", {
        method: "POST",
        body: "{}",
        headers: { "content-type": contentType },
      }),
    );
    assertEquals(response.status, 400);
    assertEquals((await response.json()).code, "MALFORMED_REQUEST");
  }
});
test("HTTP rejects malformed structured JSON media types", async () => {
  for (const contentType of ["+json", "garbage+json", "application/+json"]) {
    const response = await app().fetch(
      new Request("http://test/v1/health", {
        method: "POST",
        body: "{}",
        headers: { "content-type": contentType },
      }),
    );
    assertEquals(response.status, 415);
    assertEquals((await response.json()).code, "UNSUPPORTED_MEDIA_TYPE");
  }
});
test("invalid action output becomes a safe internal problem", async () => {
  const response = await app().fetch(new Request("http://test/v1/health"));
  const body = await response.json();
  assertEquals(response.status, 500);
  assertEquals(body.code, "INTERNAL");
  assertEquals(body.detail, englishCatalog["problems.INTERNAL.description"]);
});

test("query numbers are coerced and path params stay out of strict bodies", async () => {
  let seen: unknown;
  const registry = new ActionRegistry().register({
    name: "tasks.update-test" as CatalogActionName,
    method: HttpMethod.Patch,
    path: "/v1/tasks/:id",
    input: contractSchemas.TaskUpdate,
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: (context, input) => {
      seen = [context.params.id, input];
      return null;
    },
  });
  registry.register({
    name: "health.page-test" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/page-test",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: (_context, input) => {
      seen = input;
      return null;
    },
  });
  const server = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  await server.fetch(
    new Request("http://test/v1/tasks/not-an-id", {
      method: "PATCH",
      body: JSON.stringify({
        priority: 3,
        id: "00000000-0000-4000-8000-000000000000",
      }),
      headers: { "content-type": "application/json" },
    }),
  );
  assertEquals(seen, undefined);
  const page = await server.fetch(
    new Request("http://test/v1/page-test?limit=7"),
  );
  assertEquals(page.status, 204);
  assertEquals(seen, { limit: 7 });
});

test("request and trace IDs are reused by action and problem response", async () => {
  const registry = new ActionRegistry().register({
    name: "health.fail" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/fail",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: () => {
      throw new Error("secret");
    },
  });
  const response = await createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  }).fetch(
    new Request("http://test/v1/fail", {
      headers: {
        "x-request-id": "6f1c2b9e-3d4a-4f5b-8c7d-0e1f2a3b4c5d",
        traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
      },
    }),
  );
  const body = await response.json();
  assertEquals(body.requestId, "6f1c2b9e-3d4a-4f5b-8c7d-0e1f2a3b4c5d");
  assertEquals(body.traceId, "0123456789abcdef0123456789abcdef");
});

test("HTTP context adapter forwards the resolved principal", async () => {
  const principal = { principalId: "principal-1" };
  let seen: unknown;
  const registry = new ActionRegistry().register({
    name: "identity.context-test" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/context-test",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: (context) => {
      seen = context.principal;
      return null;
    },
  });
  const response = await createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
    createContext: () => ({ principal }),
  }).fetch(new Request("http://test/v1/context-test"));
  assertEquals(response.status, 204);
  assertEquals(seen, principal);
});

test("path-only DELETE is bodyless and NoContent is an empty 204", async () => {
  let seen = "";
  const registry = new ActionRegistry().register({
    name: "health.delete-test" as CatalogActionName,
    method: HttpMethod.Delete,
    path: "/v1/health/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: (context) => {
      seen = context.params.id;
      return null;
    },
  });
  const response = await createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  }).fetch(
    new Request("http://test/v1/health/00000000-0000-4000-8000-000000000001", {
      method: "DELETE",
      headers: { "idempotency-key": "delete-1" },
    }),
  );
  assertEquals(response.status, 204);
  assertEquals(await response.text(), "");
  assertEquals(seen, "00000000-0000-4000-8000-000000000001");
});

test("a DELETE with no route parameters and no input fields is bodyless too", async () => {
  let calls = 0;
  const registry = new ActionRegistry().register({
    name: "health.delete-self-test" as CatalogActionName,
    method: HttpMethod.Delete,
    path: "/v1/health/self",
    input: contractSchemas.Empty,
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: () => {
      calls += 1;
      return null;
    },
  });
  const response = await createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  }).fetch(
    new Request("http://test/v1/health/self", {
      method: "DELETE",
      headers: { "idempotency-key": "delete-self-1" },
    }),
  );
  assertEquals(response.status, 204);
  assertEquals(calls, 1);
});

test("unknown URLs return resource not found", async () => {
  const response = await app().fetch(new Request("http://test/v1/missing"));
  assertEquals(response.status, 404);
  assertEquals((await response.json()).code, "RESOURCE_NOT_FOUND");
});

test("GET allows implicit HEAD and DELETE with a body requires JSON", async () => {
  const registry = new ActionRegistry().register({
    name: "health.get-test" as CatalogActionName,
    method: HttpMethod.Get,
    path: "/v1/allow-test",
    input: contractSchemas.CursorQuery,
    output: contractSchemas.NoContent,
    policy: { type: "query", access: "Public" },
    handler: () => null,
  });
  registry.register({
    name: "health.delete-test" as CatalogActionName,
    method: HttpMethod.Delete,
    path: "/v1/allow-test",
    input: contractSchemas.IdPath,
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: () => null,
  });
  const server = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  const method = await server.fetch(
    new Request("http://test/v1/allow-test", {
      method: "OPTIONS",
    }),
  );
  assertEquals(method.status, 405);
  assertEquals(method.headers.get("allow"), "GET, HEAD, DELETE");
  const deleteWithBody = await server.fetch(
    new Request(
      "http://test/v1/allow-test",
      {
        method: "DELETE",
        body: "{}",
        headers: { "content-type": "text/plain" },
      },
    ),
  );
  assertEquals(deleteWithBody.status, 415);
});

test("the HTTP server preserves an empty DELETE body as bodyless", async () => {
  const registry = new ActionRegistry().register({
    name: "health.delete-live" as CatalogActionName,
    method: HttpMethod.Delete,
    path: "/v1/live-delete/:id",
    input: contractSchemas.IdPath,
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: () => null,
  });
  const app = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  const server = await serveFetch({ port: 0 }, app.fetch);
  try {
    const response = await fetch(
      `http://127.0.0.1:${server.port}/v1/live-delete/00000000-0000-4000-8000-000000000001`,
      { method: "DELETE", headers: { "idempotency-key": "delete-live" } },
    );
    assertEquals(response.status, 204);
    assertEquals(await response.text(), "");
  } finally {
    await server.shutdown();
  }
});

test("all path-only mutation methods validate supplied bodies", async () => {
  const calls: string[] = [];
  const registry = new ActionRegistry();
  for (const method of ["POST", "PATCH", "PUT"] as const) {
    registry.register({
      name: `path-only.${method.toLowerCase()}` as CatalogActionName,
      method,
      path: `/v1/path-only/${method.toLowerCase()}/:id`,
      input: contractSchemas.IdPath,
      output: contractSchemas.NoContent,
      policy: { type: "command", access: "Public" },
      handler: () => {
        calls.push(method);
        return null;
      },
    });
  }
  const server = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
    maxBodyBytes: 128,
  });
  const limited = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
    maxBodyBytes: 8,
  });
  for (const method of ["POST", "PATCH", "PUT"] as const) {
    const base =
      `http://test/v1/path-only/${method.toLowerCase()}/00000000-0000-4000-8000-000000000001`;
    const malformed = await server.fetch(
      new Request(base, {
        method,
        body: "{",
        headers: { "content-type": "application/json" },
      }),
    );
    assertEquals(malformed.status, 400);
    const conflicting = await server.fetch(
      new Request(base, {
        method,
        body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000002" }),
        headers: { "content-type": "application/json" },
      }),
    );
    assertEquals(conflicting.status, 400);
    const oversized = await limited.fetch(
      new Request(base, {
        method,
        body: "x".repeat(100),
        headers: { "content-type": "application/json" },
      }),
    );
    assertEquals(oversized.status, 413);
    assertEquals((await oversized.json()).limit, 8);
  }
  assertEquals(calls, []);
});

test("path-only opaque identifiers preserve UUID-shaped casing", async () => {
  const opaqueId = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  let seen: string | undefined;
  const registry = new ActionRegistry().register({
    name: "path-only.opaque" as CatalogActionName,
    method: HttpMethod.Put,
    path: "/v1/path-only/opaque/:key",
    input: z.object({
      key: z.string().describe("Opaque provider-owned route key."),
    }).describe("Opaque path-only command input."),
    output: contractSchemas.NoContent,
    policy: { type: "command", access: "Public" },
    handler: (_context, input) => {
      seen = input.key;
      return null;
    },
  });
  const server = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  const response = await server.fetch(
    new Request(`http://test/v1/path-only/opaque/${opaqueId}`, {
      method: "PUT",
      body: JSON.stringify({ key: opaqueId }),
      headers: { "content-type": "application/json" },
    }),
  );

  assertEquals(response.status, 204);
  assertEquals(seen, opaqueId);
});

test("every task action has one fail-closed HTTP case", async () => {
  const calls: string[] = [];
  const handlers = {
    list: () => {
      calls.push("tasks.list");
      throw new Error("TASK_HANDLER_INVOKED");
    },
    get: () => {
      calls.push("tasks.get");
      throw new Error("TASK_HANDLER_INVOKED");
    },
    create: () => {
      calls.push("tasks.create");
      throw new Error("TASK_HANDLER_INVOKED");
    },
    update: () => {
      calls.push("tasks.update");
      throw new Error("TASK_HANDLER_INVOKED");
    },
    createDependency: () => null as never,
    deleteDependency: () => null as never,
    targetGet: () => null as never,
    targetSave: () => null as never,
    modelsList: () => null as never,
    transcriptList: () => null as never,
    previewGet: () => null as never,
    previewStart: () => null as never,
    previewStop: () => null as never,
    simulatorGet: () => null as never,
    simulatorStart: () => null as never,
    simulatorStop: () => null as never,
    simulatorInput: () => null as never,
    referencesResolve: () => null as never,
    referencesSearch: () => null as never,
    referencesList: () => null as never,
    runsCreate: () => null as never,
    runsList: () => null as never,
    runsGet: () => null as never,
    runActivityList: () => null as never,
    runStepsList: () => null as never,
    workflowPresetsList: () => null as never,
    usageList: () => {
      calls.push("usage.list");
      throw new Error("TASK_HANDLER_INVOKED");
    },
    sync: () => {
      calls.push("sync.snapshot");
      throw new Error("TASK_HANDLER_INVOKED");
    },
  };
  const registry = createTaskActionRegistry(handlers);
  const id = "00000000-0000-4000-8000-000000000001";
  const traceparent = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
  const httpCases = new Map<string, Request>([
    ["tasks.list", new Request("http://test/v1/tasks")],
    ["tasks.get", new Request(`http://test/v1/tasks/${id}`)],
    ["usage.list", new Request("http://test/v1/usage")],
    [
      "sync.snapshot",
      new Request(`http://test/v1/sync?scopeType=task&scopeId=${id}`),
    ],
    [
      "tasks.create",
      new Request("http://test/v1/tasks", {
        method: "POST",
        body: JSON.stringify({
          applicationId: id,
          taskType: "feature",
          title: "Contract test task",
        }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "tasks.update",
      new Request(`http://test/v1/tasks/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ title: "Updated contract test task" }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskDependencies.create",
      new Request(`http://test/v1/tasks/${id}/dependencies`, {
        method: "POST",
        body: JSON.stringify({ dependsOnTaskId: id, condition: "completed" }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskDependencies.delete",
      new Request(`http://test/v1/tasks/${id}/dependencies/${id}`, {
        method: "DELETE",
      }),
    ],
    ["taskTargets.get", new Request(`http://test/v1/tasks/${id}/target`)],
    ["taskModels.list", new Request(`http://test/v1/tasks/${id}/models`)],
    [
      "tasks.transcript",
      new Request(`http://test/v1/tasks/${id}/transcript?limit=10`),
    ],
    ["taskPreview.get", new Request(`http://test/v1/tasks/${id}/preview`)],
    [
      "taskPreview.start",
      new Request(`http://test/v1/tasks/${id}/preview/start`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskPreview.stop",
      new Request(`http://test/v1/tasks/${id}/preview/stop`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      }),
    ],
    ["taskSimulator.get", new Request(`http://test/v1/tasks/${id}/simulator`)],
    [
      "taskSimulator.start",
      new Request(`http://test/v1/tasks/${id}/simulator/start`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskSimulator.stop",
      new Request(`http://test/v1/tasks/${id}/simulator/stop`, {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskSimulator.input",
      new Request(`http://test/v1/tasks/${id}/simulator/input`, {
        method: "POST",
        body: JSON.stringify({ kind: "key", key: "back" }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "taskTargets.save",
      new Request(`http://test/v1/tasks/${id}/target/save`, {
        method: "POST",
        body: JSON.stringify({ saveAs: "new_file", currentVersionId: id }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "runs.create",
      new Request(`http://test/v1/tasks/${id}/runs`, {
        method: "POST",
        body: JSON.stringify({
          workflowVersionId: id,
          executionMode: "cloud_only",
        }),
        headers: { "content-type": "application/json" },
      }),
    ],
    ["runs.list", new Request(`http://test/v1/tasks/${id}/runs`)],
    ["runs.get", new Request(`http://test/v1/runs/${id}`)],
    ["runActivity.list", new Request(`http://test/v1/runs/${id}/activity`)],
    [
      "references.resolve",
      new Request("http://test/v1/references/resolve", {
        method: "POST",
        body: JSON.stringify({ urls: ["https://github.com/acme/storefront"] }),
        headers: { "content-type": "application/json" },
      }),
    ],
    [
      "references.search",
      new Request("http://test/v1/references/search?query=a"),
    ],
    [
      "taskReferences.list",
      new Request(`http://test/v1/tasks/${id}/references`),
    ],
    ["runSteps.list", new Request(`http://test/v1/runs/${id}/steps`)],
    [
      "workflowPresets.list",
      new Request(`http://test/v1/workflow-presets?repositoryId=${id}`),
    ],
  ]);
  assertEquals(
    [...httpCases.keys()].sort(),
    registry.list().map(({ name }) => name).sort(),
  );

  const app = createApiRouter({
    publicBaseUrl: "http://localhost:8788",
    registry,
  });
  for (const [, request] of httpCases) {
    const requestId = crypto.randomUUID();
    request.headers.set("x-request-id", requestId);
    request.headers.set("traceparent", traceparent);
    const response = await app.fetch(request);
    const body = await response.json();
    assertEquals(response.status, 403);
    assertEquals(
      response.headers.get("content-type"),
      "application/problem+json",
    );
    assertEquals(body.code, "AUTH_FORBIDDEN");
    assertEquals(
      body.detail,
      englishCatalog["problems.AUTH_FORBIDDEN.description"],
    );
    assertEquals(body.requestId, requestId);
    assertEquals(body.traceId, "0123456789abcdef0123456789abcdef");
    assertEquals(JSON.stringify(body).includes("TASK_HANDLER_INVOKED"), false);
  }
  assertEquals(calls, []);
});

test("RunControlCapability accepts only canonical control actions", () => {
  const valid = ["pause", "resume", "cancel", "interrupt"] as const;
  for (const action of valid) {
    assertEquals(
      contractSchemas.RunControlCapability.safeParse({
        action,
        canRequest: true,
        reason: "allowed",
      }).success,
      true,
    );
  }
  assertEquals(
    contractSchemas.RunControlCapability.safeParse({
      action: "harness.implement",
      canRequest: true,
      reason: "allowed",
    }).success,
    false,
  );
  const generated = generateContracts();
  const schemas = (generated.openapi.components as {
    schemas: Record<
      string,
      { properties?: Record<string, { enum?: string[] }> }
    >;
  }).schemas;
  assertEquals(schemas.RunControlCapability.properties?.action?.enum, [
    "pause",
    "resume",
    "cancel",
    "interrupt",
  ]);
  const workerActions = schemas.JobAssignment.properties?.action?.enum;
  assertEquals(workerActions, Object.keys(transportSchemas.workerActions));
  for (const action of valid) {
    assertEquals(workerActions?.includes(action), false);
  }
});

test("execution control registers the canonical generated route", async () => {
  const app = createExecutionRunControlApp({
    database: {} as never,
    browserSession: async (_context, next) => await next(),
    publicBaseUrl: "https://bakery.example",
    secret: "contract-test-secret",
  });
  const response = await app.fetch(
    new Request(
      "https://bakery.example/v1/runs/00000000-0000-4000-8000-000000000001/controls",
      { method: "OPTIONS" },
    ),
  );
  assertEquals(response.status, 405);
  assertEquals(response.headers.get("allow"), "GET, HEAD, POST");
});
