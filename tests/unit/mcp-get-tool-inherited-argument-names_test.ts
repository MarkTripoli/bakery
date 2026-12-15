import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  ActionKind,
  ActionRegistry,
  coerceQueryInput,
  HttpMethod,
} from "../../packages/contracts/src/action-registry.ts";
import {
  ActionAccess,
  contractSchemas,
  OrganizationContextPolicy,
} from "../../packages/contracts/src/contracts.ts";
import { createMcpCatalogTools } from "../../apps/server/src/platform/mcp/catalog-tools.ts";
import type { McpGrant } from "../../apps/server/src/platform/mcp/guard.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const PRINCIPAL = "00000000-0000-4000-8000-000000000002";

function tasksListRegistry(): ActionRegistry {
  const registry = new ActionRegistry({
    run: (_action, context, _input, next) => next(context),
  });
  registry.register({
    name: "tasks.list",
    method: HttpMethod.Get,
    path: "/v1/tasks",
    input: contractSchemas.TaskQuery,
    output: contractSchemas["Page<Task>"],
    policy: {
      type: ActionKind.Query,
      access: ActionAccess.Developer,
      organizationContext: OrganizationContextPolicy.None,
    },
    handler: () => ({ items: [], nextCursor: null }),
  } as never);
  return registry;
}

const grant = {
  providerUserId: "provider-user",
  clientId: "client",
  organizationId: ORGANIZATION,
  principalId: PRINCIPAL,
  tokenScopes: [],
  consentScopes: [],
  scopes: [],
} as unknown as McpGrant;

const inheritedNames = [
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "__proto__",
];

test("query coercion reads only the schema's own fields, never an inherited name", () => {
  for (const name of inheritedNames) {
    assertEquals(
      coerceQueryInput(contractSchemas.TaskQuery, { [name]: "1" }),
      Object.fromEntries([[name, "1"]]),
      name,
    );
  }
});

test("a GET-backed MCP tool answers malformed-request for an inherited argument name", async () => {
  const runner = createMcpCatalogTools({
    publicOrigin: "http://127.0.0.1:8788",
    registries: [tasksListRegistry()],
    loadSubject: () =>
      Promise.resolve({
        principalId: PRINCIPAL,
        principalType: "human",
      }),
  });
  const tool = runner.get("bakery_tasks_list")!;
  for (const name of ["foo", ...inheritedNames]) {
    const outcome = await runner.run(tool, grant, { [name]: 1 });
    assertEquals(outcome.ok, false, name);
    assertEquals(
      outcome.ok ? null : outcome.problem.code,
      "MALFORMED_REQUEST",
      name,
    );
  }
});
