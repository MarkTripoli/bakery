import { test } from "node:test";
import { assert } from "../helpers/assert.ts";
import { createCatalogActionRegistry } from "../../apps/server/src/modules/catalog/actions.ts";
import { SKILL_DRAFT_MAX_BYTES } from "../../apps/server/src/modules/catalog/skill-drafts.ts";

const commandRunner = { run: () => Promise.reject(new Error("not run")) };

test("saving a draft file accepts a request carrying a file up to the whole skill limit", () => {
  const registry = createCatalogActionRegistry({} as never, {
    commandRunner: commandRunner as never,
  });
  const save = registry.list().find((action) =>
    action.name === "skillDraftFiles.save"
  );
  assert(save !== undefined);
  const base64Bytes = Math.ceil(SKILL_DRAFT_MAX_BYTES / 3) * 4;
  assert(
    (save.requestMaxBytes ?? 0) > base64Bytes,
    `requestMaxBytes ${save.requestMaxBytes} must exceed ${base64Bytes}`,
  );
});
