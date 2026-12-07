import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  archiveInput,
  changed,
  createInputs,
  editInputs,
  nameProblem,
  namesOf,
  otherNames,
  refusedOther,
  valuesOf,
} from "../../apps/web/src/pages/projects/names-state.ts";

const binding = (over: Record<string, unknown> = {}) =>
  ({
    id: "b1",
    organizationId: "o",
    applicationId: "a",
    role: "api",
    alias: null,
    repositoryId: "r1",
    repositorySlug: "api-service",
    provenance: null,
    version: 3,
    archivedAt: null,
    ...over,
  }) as never;

test("a repository's names are its own, active ones first, each group by name", () => {
  const list = [
    binding({ id: "1", role: "z" }),
    binding({ id: "2", role: "b", archivedAt: "2026-01-01T00:00:00.000Z" }),
    binding({ id: "3", role: "a" }),
    binding({ id: "4", role: "other", repositoryId: "r2" }),
  ];
  assertEquals(
    namesOf(list, "r1").map((item: { id: string }) => item.id),
    ["3", "1", "2"],
  );
});

test("a name is required and each field is bounded", () => {
  const ok = { name: "api", others: "", note: "" };
  assertEquals(nameProblem(ok), null);
  assertEquals(nameProblem({ ...ok, name: "  " }), "empty");
  assertEquals(nameProblem({ ...ok, others: "x".repeat(201) }), "tooLong");
  assertEquals(nameProblem({ ...ok, note: "x".repeat(200) }), null);
});

test("other names split on commas, trimmed, without blanks or repeats", () => {
  assertEquals(otherNames("web, api, , Web ,api"), ["web", "api"]);
  assertEquals(otherNames("  "), []);
});

test("adding writes the name, then each other name as a name of its own", () => {
  const writes = createInputs("a", "r1", {
    name: " api ",
    others: "web, API, core",
    note: " n ",
  });
  assertEquals(
    writes.map((write) => [write.name, write.input.role, write.input.alias]),
    [["web", "web", null], ["core", "core", null], [null, "api", null]],
  );
  assertEquals(writes[0]!.input, {
    applicationId: "a",
    repositoryId: "r1",
    role: "web",
    alias: null,
    provenance: "n",
  });
  assertEquals(
    createInputs("a", "r1", { name: "api", others: " ", note: "" }).length,
    1,
  );
});

test("editing keeps a saved alias and writes only the other names not yet saved", () => {
  const { update, creates } = editInputs(binding({ alias: "backend" }), {
    name: "api",
    others: "backend, core",
    note: "",
  });
  assertEquals(update, {
    expectedVersion: 3,
    role: "api",
    alias: "backend",
    provenance: null,
  });
  assertEquals(creates.map((write) => write.input.role), ["core"]);
  assertEquals(
    editInputs(binding({ alias: "backend" }), {
      name: "api",
      others: "",
      note: "",
    }).update.alias,
    null,
  );
});

test("an other name the server would refuse is found before anything is sent", () => {
  const ok = { name: "api", others: "web", note: "" };
  assertEquals(refusedOther(ok), null);
  assertEquals(
    refusedOther({ ...ok, others: "web, my service" }),
    "my service",
  );
  assertEquals(refusedOther({ ...ok, others: "-web" }), "-web");
});

test("archive and restore switch the same name off and on, carrying the version", () => {
  const now = new Date("2026-02-03T04:05:06.000Z");
  assertEquals(archiveInput(binding(), now), {
    expectedVersion: 3,
    archivedAt: "2026-02-03T04:05:06.000Z",
  });
  assertEquals(
    archiveInput(binding({ archivedAt: "2026-01-01T00:00:00.000Z" }), now),
    { expectedVersion: 3, archivedAt: null },
  );
});

test("a name is changed only when a value differs from what is saved", () => {
  const saved = binding({ alias: "backend", provenance: "from the wiki" });
  assertEquals(changed(saved, valuesOf(saved)), false);
  assertEquals(changed(saved, { ...valuesOf(saved), note: "other" }), true);
  assertEquals(changed(saved, { ...valuesOf(saved), name: " api " }), false);
  assertEquals(
    changed(saved, { ...valuesOf(saved), others: "backend, core" }),
    true,
  );
  assertEquals(changed(saved, { ...valuesOf(saved), others: "" }), true);
});
