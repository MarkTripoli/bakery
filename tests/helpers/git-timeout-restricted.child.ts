import process from "node:process";
import {
  createSkillSourceAdapterForTest,
  SkillSourceAdapterError,
} from "../../apps/server/src/modules/catalog/source-adapters.ts";

const adapter = createSkillSourceAdapterForTest({
  allowInsecureLoopback: true,
  timeoutMs: 1_000,
});
try {
  await adapter.fetchPinnedSource({
    sourceType: "git",
    locator: process.argv[2]!,
    requestedRevision: "main",
  });
  console.log("fetched");
} catch (error) {
  console.log(error instanceof SkillSourceAdapterError ? error.code : "other");
}
