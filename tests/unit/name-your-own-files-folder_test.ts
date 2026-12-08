import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  isOwnFolder,
  kindText,
  searchPlace,
} from "../../apps/web/src/pages/files/files-state.ts";
import { stepTitle } from "../../apps/web/src/pages/task-timeline.ts";
import type { Translator } from "@bakery/i18n";

test("only a person's own top folder is named as theirs, however the server parents it (#446)", () => {
  const personal = (path: string, kind: "folder" | "file" = "folder") =>
    isOwnFolder({ path, kind, policy: "personal" });
  assertEquals(personal("/users/4f5170e2-d899-442f-ac73-5a4a5c1f5ebd"), true);
  assertEquals(personal("/users/me/drafts"), false);
  assertEquals(personal("/users/me/notes.md", "file"), false);
  assertEquals(personal("/users"), false);
  assertEquals(
    isOwnFolder({ path: "/shared/team", kind: "folder", policy: "working" }),
    false,
  );
});

test("a search hit's folder reads as the breadcrumb does, never as a person's id (#446)", () => {
  const place = (path: string, folderNames: string[]) =>
    searchPlace({ path, folderNames }, (key) => key);
  const person = "4f5170e2-d899-442f-ac73-5a4a5c1f5ebd";
  assertEquals(
    place(`/users/${person}/uploads/a.txt`, ["users", person, "uploads"]),
    "files.root.yoursName / uploads",
  );
  assertEquals(
    place(`/users/${person}/a.txt`, ["users", person]),
    "files.root.yoursName",
  );
  assertEquals(
    place("/projects/web/artifacts/fix-login-1a2b3c4d/plan.md", [
      "projects",
      "web",
      "artifacts",
      "Fix the login redirect",
    ]),
    "files.root.name.projects / web / artifacts / Fix the login redirect",
  );
  assertEquals(place("/notes.txt", []), "files.breadcrumb.root");
});

test("a run's output folders in a search hit read as the folder list and the run page do (#446)", () => {
  const t: Translator = (key, values) =>
    values === undefined ? key : `${key}${JSON.stringify(values)}`;
  const stepKey = "files@2.fixes@3.repair";
  const passes = [
    { loop: "forEach" as const, pass: 2, max: 5 },
    { loop: "repeat" as const, pass: 3, max: 5 },
  ];
  const place = searchPlace({
    path: "/projects/web/artifacts/fix-1a2b3c4d/runs/ccb6854b/step/report.md",
    folderNames: [
      "projects",
      "Fix the login redirect",
      "runs",
      "ccb6854b-b748-4f5f-81ad-4290f0055318",
      "files@2.fixes@3.repair",
    ],
    folderRuns: [
      { index: 2, runFolder: "runs", runNumber: null, runStepKey: null },
      { index: 3, runFolder: "run", runNumber: 3, runStepKey: null },
      {
        index: 4,
        runFolder: "step",
        runNumber: null,
        runStepKey: stepKey,
        runStepPasses: passes,
      },
    ],
  }, t);
  assertEquals(
    place,
    [
      "files.root.name.projects",
      "Fix the login redirect",
      "files.runs.all",
      'files.runs.one{"number":3}',
      stepTitle(t, { stepKey, passes }),
    ].join(" / "),
  );
  assert(
    stepTitle(t, { stepKey, passes }) !==
      stepTitle(t, {
        stepKey: "files@1.fixes@3.repair",
        passes: [
          { loop: "forEach", pass: 1, max: 5 },
          passes[1],
        ],
      }),
  );
});

test("a stored kind reads as a label, never as its stored id (#446)", () => {
  const read = (kind: string) => kindText(kind, (key) => key);
  assertEquals(read("attachment"), "files.kind.artifact.attachment");
  assertEquals(read("workflow"), "files.library.kind.workflow");
  assertEquals(read("research-questions"), "Research-questions");
});
