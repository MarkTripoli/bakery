import { readFileSync } from "node:fs";
import { assert, assertEquals } from "@std/assert";

const workflow = readFileSync(
  ".github/workflows/description-policy.yml",
  "utf8",
);

Deno.test("description policy uses an event GitHub starts on a public repository", () => {
  assert(!workflow.includes("pull_request_target"));
  assert(/^ {2}pull_request:$/m.test(workflow));
});

Deno.test("the pull request validator is checked out from the base commit", () => {
  const job = workflow.slice(
    workflow.indexOf("\n  pull-request:\n"),
    workflow.indexOf("\n  verification:\n"),
  );
  assertEquals(
    [...job.matchAll(/^ +ref: (.+)$/gm)].map((match) => match[1]),
    ["${{ github.event.pull_request.base.sha }}"],
  );
});
