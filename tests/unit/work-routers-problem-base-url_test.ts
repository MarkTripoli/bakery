import { test } from "node:test";
import type { MiddlewareHandler } from "hono";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";
import type { AuthVariables } from "../../apps/server/src/modules/auth/middleware.ts";
import type { ActionRegistry } from "@bakery/contracts/http";
import { createNotificationRoutes } from "../../apps/server/src/modules/work/notification-routes.ts";
import { createGroupRoutes } from "../../apps/server/src/modules/work/group-routes.ts";
import { createRunRequestRoutes } from "../../apps/server/src/modules/work/run-request-routes.ts";
import { createNotificationActionRegistry } from "../../apps/server/src/modules/work/notification-actions.ts";
import { createGroupActionRegistry } from "../../apps/server/src/modules/work/group-actions.ts";
import { createRunRequestActionRegistry } from "../../apps/server/src/modules/work/run-request-actions.ts";

const PUBLIC_BASE_URL = "https://bakery.example.test";
const SECRET = "test-cursor-secret-of-enough-length";
const database = {} as PgDatabase;
const session: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  _context,
  next,
) => {
  await next();
};

function unusedMethodRequest(registry: ActionRegistry): Request {
  const action = registry.list()[0]!;
  const used = registry.list().filter((each) => each.path === action.path)
    .map((each) => each.method);
  const method = ["PUT", "PATCH", "DELETE", "POST"].find((candidate) =>
    !used.includes(candidate as never)
  )!;
  const path = action.path.replace(
    /:[A-Za-z0-9_]+/g,
    "00000000-0000-4000-8000-000000000001",
  );
  return new Request(`http://127.0.0.1${path}`, { method });
}

const routers = [
  {
    name: "notifications",
    app: createNotificationRoutes({
      database,
      session,
      cursorSecret: SECRET,
      publicBaseUrl: PUBLIC_BASE_URL,
    }),
    registry: createNotificationActionRegistry(database, SECRET),
  },
  {
    name: "groups",
    app: createGroupRoutes({
      database,
      session,
      publicBaseUrl: PUBLIC_BASE_URL,
    }),
    registry: createGroupActionRegistry(database),
  },
  {
    name: "run requests",
    app: createRunRequestRoutes({
      database,
      session,
      cursorSecret: SECRET,
      publicBaseUrl: PUBLIC_BASE_URL,
    }),
    registry: createRunRequestActionRegistry(database, SECRET),
  },
];

for (const router of routers) {
  test(`a ${router.name} problem links to the server's public base URL`, async () => {
    const response = await router.app.fetch(
      unusedMethodRequest(router.registry),
    );
    assertEquals(response.status, 405);
    const problem = await response.json() as { type: string };
    assert(
      problem.type.startsWith(`${PUBLIC_BASE_URL}/problems/`),
      `${router.name} problem type was ${problem.type}`,
    );
  });
}
