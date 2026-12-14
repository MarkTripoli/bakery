import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { ZodType } from "zod";
import {
  ConversationImplementedAction,
  conversationImplementedActions,
} from "../../packages/contracts/src/implemented-actions.ts";
import {
  CoordinatorEffectSchema,
  CoordinatorFailureSchema,
  CoordinatorNoopEffectSchema,
  CoordinatorPlanRevisionEffectSchema,
  CoordinatorQuestionEffectSchema,
  CoordinatorReplyEffectSchema,
  CoordinatorScriptSchema,
  createUnavailableCoordinatorExecutor,
} from "../../apps/server/src/modules/conversation/coordinator.ts";

const catalog = JSON.parse(
  await readFile("docs/technical-design/api-catalog.json", "utf8"),
) as { actions: Array<Record<string, unknown>> };

test("every implemented conversation action is a catalog action with permission and organization context", () => {
  assertEquals(conversationImplementedActions.length, 19);
  for (const name of Object.values(ConversationImplementedAction)) {
    const entry = catalog.actions.find((action) => action.action === name);
    assert(entry, `${name} missing from the catalog`);
    assert(typeof entry.permission === "string", `${name} has no permission`);
    assertEquals(entry.organizationContext, "required_authenticated_context");
  }
});

test("coordinator effect schemas carry meaningful descriptions", () => {
  const schemas: ZodType[] = [
    CoordinatorEffectSchema,
    CoordinatorReplyEffectSchema,
    CoordinatorQuestionEffectSchema,
    CoordinatorPlanRevisionEffectSchema,
    CoordinatorNoopEffectSchema,
    CoordinatorFailureSchema,
    CoordinatorScriptSchema,
  ];
  for (const schema of schemas) {
    assert((schema.description ?? "").trim().length >= 10);
  }
  assert(
    CoordinatorReplyEffectSchema.safeParse({ type: "reply", body: "hi" })
      .success,
  );
  assert(
    !CoordinatorReplyEffectSchema.safeParse({ type: "reply", body: "" })
      .success,
  );
  assert(!CoordinatorEffectSchema.safeParse({ type: "decide" }).success);
});

test("conversation turn contract exposes the closed lifecycle", async () => {
  const schemas = JSON.parse(
    await readFile("docs/technical-design/transport-schemas.json", "utf8"),
  ) as { outputs: { ConversationTurn: { fieldTypes: { status: string } } } };
  assertEquals(
    schemas.outputs.ConversationTurn.fieldTypes.status,
    "enum(queued|active|cancel_requested|completed|failed|canceled)",
  );
});

test("the production executor never fabricates output", async () => {
  const result = await createUnavailableCoordinatorExecutor().execute(
    {} as never,
    new AbortController().signal,
  );
  assertEquals(result.status, "failed");
  assert(
    result.status === "failed" && result.code === "coordinator_unavailable",
  );
});
