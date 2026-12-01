import { isSkillExecutableMedia } from "../../apps/server/src/modules/catalog/validation.ts";
import { assertEquals } from "@std/assert";
import {
  base64ToText,
  groupFiles,
  isScript,
  isTextContent,
  isTextMedia,
  mediaTypeFor,
  mediaTypeOf,
  pathProblem,
  problemWords,
  slugOf,
  splitName,
  textToBase64,
  typedCheck,
  typedDraft,
} from "../../apps/web/src/pages/library/skill-draft-state.ts";

const file = (path: string, id = path) => ({
  id,
  path,
  mediaType: "text/markdown",
  isExecutable: false,
  sizeBytes: 10,
  sha256: "a".repeat(64),
});

Deno.test("a slug is made from the name: lowercase, digits and single hyphens", () => {
  assertEquals(slugOf("Release checklist, v2!"), "release-checklist-v2");
  assertEquals(slugOf("  Café   au lait  "), "cafe-au-lait");
  assertEquals(slugOf("!!!"), "skill");
  assertEquals(slugOf("a".repeat(150)).length, 100);
});

Deno.test("text media are the ones the editor can show", () => {
  assertEquals(isTextMedia("text/markdown; charset=utf-8"), true);
  assertEquals(isTextMedia("application/json"), true);
  assertEquals(isTextMedia("application/vnd.api+json"), true);
  assertEquals(isTextMedia("application/octet-stream"), false);
  assertEquals(isTextMedia("image/png"), false);
});

Deno.test("a file's type and whether it is a script come from its name", () => {
  assertEquals(mediaTypeOf("SKILL.md"), "text/markdown");
  assertEquals(mediaTypeOf("scripts/check.sh"), "text/x-shellscript");
  assertEquals(mediaTypeOf("notes"), "text/plain");
  assertEquals(isScript("scripts/check.sh"), true);
  assertEquals(isScript("SKILL.md"), false);
});

Deno.test("a file's type comes from its bytes first, then what the browser says", () => {
  const png = btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10, 0));
  const jpeg = btoa(String.fromCharCode(255, 216, 255, 224, 0, 16));
  const gif = btoa("GIF89a\0\0");
  const webp = btoa("RIFF\0\0\0\0WEBPVP8 ");
  const pdf = btoa("%PDF-1.7\n%\xe2\xe3\xcf\xd3");
  assertEquals(mediaTypeFor("shot.png", png), "image/png");
  assertEquals(mediaTypeFor("notes.md", png), "image/png");
  assertEquals(
    mediaTypeFor("shot", png, "application/octet-stream"),
    "image/png",
  );
  assertEquals(mediaTypeFor("a.jpg", jpeg), "image/jpeg");
  assertEquals(mediaTypeFor("a.gif", gif), "image/gif");
  assertEquals(mediaTypeFor("a.webp", webp), "image/webp");
  assertEquals(mediaTypeFor("a.pdf", pdf), "application/pdf");
  assertEquals(
    mediaTypeFor("a.dat", btoa("\xff\xfe"), "image/avif"),
    "image/avif",
  );
  assertEquals(
    mediaTypeFor("a.dat", btoa("\xff\xfe"), "text/plain"),
    "application/octet-stream",
  );
  assertEquals(
    mediaTypeFor("shot.png", textToBase64("not an image")),
    "text/plain",
  );
  assertEquals(
    mediaTypeFor("a.dat", btoa("\xff\xfe")),
    "application/octet-stream",
  );
  assertEquals(mediaTypeFor("notes.md", textToBase64("café")), "text/markdown");
  assertEquals(mediaTypeFor("LICENSE", textToBase64("MIT")), "text/plain");
  assertEquals(isTextContent(textToBase64("")), true);
});

Deno.test("every name offered as runnable gets a type the server lets run", () => {
  for (const name of ["a.sh", "a.bash", "a.py", "a.js", "a.ts", "a.rb"]) {
    if (!isScript(name)) continue;
    assertEquals(isSkillExecutableMedia(mediaTypeOf(name)), true, name);
  }
  assertEquals(isScript("a.js"), false);
});

Deno.test("a long name keeps its end whole", () => {
  assertEquals(splitName("SKILL.md"), { head: "SKILL.md" });
  assertEquals(splitName("examples/good-answer.md"), {
    head: "examples/go",
    end: "od-answer.md",
  });
});

Deno.test("text survives the trip to base64 and back, accents included", () => {
  const text = "Plain words, café, 日本語\n";
  assertEquals(base64ToText(textToBase64(text)), text);
  assertEquals(textToBase64(""), "");
});

Deno.test("a new file name is refused for the reasons a person can fix", () => {
  const files = [file("SKILL.md"), file("examples/a.md")];
  assertEquals(pathProblem(files, "  "), "empty");
  assertEquals(pathProblem(files, "skill.MD"), "taken");
  assertEquals(pathProblem(files, "/abs.md"), "invalid");
  assertEquals(pathProblem(files, "a/../b.md"), "invalid");
  assertEquals(pathProblem(files, "dir//b.md"), "invalid");
  assertEquals(pathProblem(files, "x".repeat(501)), "tooLong");
  assertEquals(pathProblem(files, "scripts/check.sh"), null);
  assertEquals(pathProblem(files, "SKILL.md", "SKILL.md"), null);
  const full = Array.from({ length: 256 }, (_, index) => file(`f${index}.md`));
  assertEquals(pathProblem(full, "extra.md"), "full");
  assertEquals(pathProblem(full, "renamed.md", "f1.md"), null);
});

Deno.test("files are grouped as the instructions and the rest", () => {
  const draft = {
    entryPath: "SKILL.md",
    files: [file("a.md"), file("SKILL.md"), file("b.md")],
  };
  const grouped = groupFiles(draft);
  assertEquals(grouped.entry?.path, "SKILL.md");
  assertEquals(grouped.others.map((item) => item.path), ["a.md", "b.md"]);
  assertEquals(groupFiles({ entryPath: "SKILL.md", files: [] }).entry, null);
});

Deno.test("a problem says where it is and what is wrong", () => {
  const problem = {
    column: null,
    severity: "error" as const,
    params: {},
    code: "c",
    message: "Bad.",
    missingPath: null,
  };
  assertEquals(problemWords({ ...problem, file: null, line: null }), {
    where: { key: "library.skills.editor.problems.where.whole", values: {} },
    sentence: "Bad.",
  });
  assertEquals(problemWords({ ...problem, file: "SKILL.md", line: null }), {
    where: "SKILL.md",
    sentence: "Bad.",
  });
  assertEquals(problemWords({ ...problem, file: "SKILL.md", line: 3 }), {
    where: {
      key: "library.skills.editor.problems.where.line",
      values: { file: "SKILL.md", line: 3 },
    },
    sentence: "Bad.",
  });
  assertEquals(
    problemWords({ ...problem, file: "SKILL.md", line: 3, column: 18 }),
    {
      where: {
        key: "library.skills.editor.problems.where.column",
        values: { file: "SKILL.md", line: 3, column: 18 },
      },
      sentence: "Bad.",
    },
  );
});

Deno.test("a missing licence is said in plain words, not the server's", () => {
  assertEquals(
    problemWords({
      file: null,
      line: null,
      column: null,
      severity: "error",
      params: {},
      code: "license",
      message: "The manifest needs a license of 1 to 200 printable characters.",
      missingPath: null,
    }),
    {
      where: {
        key: "library.skills.editor.problems.where.settings",
        values: {},
      },
      sentence: { key: "library.skills.editor.problems.licence", values: {} },
    },
  );
});

Deno.test("what the contract leaves untyped is read as files and problems, and shapes that are not are dropped", () => {
  const draft = typedDraft({
    id: "d",
    skillId: "s",
    baseVersionId: null,
    baseRevision: null,
    entryPath: "SKILL.md",
    license: null,
    files: [file("SKILL.md"), { path: 3 }, null],
    totalBytes: 10,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as never);
  assertEquals(draft.files.map((item) => item.path), ["SKILL.md"]);
  const check = typedCheck({
    ok: false,
    draftVersion: 2,
    problems: [{
      file: "a.md",
      line: 2,
      code: "x",
      message: "M",
      missingPath: null,
    }, "nope"],
  } as never);
  assertEquals(check.problems, [
    {
      file: "a.md",
      line: 2,
      column: null,
      severity: "error",
      params: {},
      code: "x",
      message: "M",
      missingPath: null,
    },
  ]);
});

Deno.test("a server problem that starts with Column N gives the column and the rest", () => {
  const check = typedCheck({
    ok: false,
    draftVersion: 2,
    problems: [{
      file: "SKILL.md",
      line: 3,
      code: "invalid_yaml",
      message: "Column 18: The colon starts a new field.",
      missingPath: null,
    }],
  } as never);
  assertEquals(check.problems, [{
    file: "SKILL.md",
    line: 3,
    column: 18,
    severity: "error",
    params: {},
    code: "invalid_yaml",
    message: "The colon starts a new field.",
    missingPath: null,
  }]);
});

Deno.test("a server problem keeps its severity, its params and the column the server gave", () => {
  const check = typedCheck({
    ok: true,
    draftVersion: 2,
    problems: [{
      file: "SKILL.md",
      line: 4,
      column: 7,
      severity: "warning",
      params: { target: "b.md", skip: [1], count: 2 },
      code: "reference_chain",
      message: "M",
      missingPath: null,
    }],
  } as never);
  assertEquals(check.problems[0].severity, "warning");
  assertEquals(check.problems[0].column, 7);
  assertEquals(check.problems[0].params, { target: "b.md", count: 2 });
});
