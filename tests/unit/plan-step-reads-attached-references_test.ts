import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { claudeAddedDirectories } from "../../apps/worker/src/claude-harness.ts";

const prepared = {
  ok: true as const,
  promptSection: "",
  documentSection: "",
  skillSection: "",
  skillDirectories: [] as readonly string[],
};

test("a plan step with attached references can read their directory beside the repository", () => {
  assertEquals(
    claudeAddedDirectories({ ...prepared, contextDir: "/attempt/context" }),
    ["--add-dir", "/attempt/context"],
  );
});

test("a plan step with nothing attached gets no extra directory", () => {
  assertEquals(claudeAddedDirectories(prepared), []);
});
