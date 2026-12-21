import { Hono, type MiddlewareHandler } from "hono";
import { createApiRouter } from "@bakery/contracts/http";
import type { PgDatabase } from "../../../platform/database.ts";
import {
  type AuthVariables,
  createActionContext,
} from "../../auth/middleware.ts";
import {
  AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
  createAutomationsActionRegistry,
  createAutomationsHandlers,
  createAutomationTriggerActionRegistry,
  createAutomationTriggerHandlers,
} from "./actions.ts";
import { startFromTrigger } from "./inbound.ts";

export function createAutomationsRoutes(options: {
  database: PgDatabase;
  browserSession: MiddlewareHandler<{ Variables: AuthVariables }>;
  publicBaseUrl: string;
  cursorSecret: string;
}) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use("/v1/automations", options.browserSession);
  app.use("/v1/automations/*", options.browserSession);
  app.route(
    "/",
    createApiRouter({
      registry: createAutomationsActionRegistry(
        options.database,
        createAutomationsHandlers(options.cursorSecret),
      ),
      publicBaseUrl: options.publicBaseUrl,
      createContext: createActionContext,
    }),
  );
  app.route(
    "/",
    createApiRouter({
      registry: createAutomationTriggerActionRegistry(
        createAutomationTriggerHandlers((call) =>
          startFromTrigger(options.database, call)
        ),
      ),
      publicBaseUrl: options.publicBaseUrl,
      maxBodyBytes: AUTOMATION_TRIGGER_BODY_LIMIT_BYTES,
    }),
  );
  return app;
}
