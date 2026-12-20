import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  acceptsLateNote,
  carriesPlanNotes,
} from "../../apps/server/src/modules/execution/step-notes.ts";

test("a completed plan step accepts a late note", () => {
  assertEquals(acceptsLateNote("plan", "completed"), true);
});

test("a running plan step and a completed other step still refuse a note", () => {
  assertEquals(acceptsLateNote("plan", "running"), false);
  assertEquals(acceptsLateNote("phases.build_the_phase", "completed"), false);
});

test("build and fix actions carry plan notes and other actions do not", () => {
  assertEquals(carriesPlanNotes("harness.implement"), true);
  assertEquals(carriesPlanNotes("harness.repair"), true);
  assertEquals(carriesPlanNotes("agent.freeform"), false);
});
