import { test } from "node:test";
import { assertEquals, assertNotEquals } from "../helpers/assert.ts";
import {
  CODE_LANGUAGES,
  codeLanguage,
  codeLanguageNamed,
} from "../../apps/web/src/lib/code-language.ts";
import { loadCodeLanguage } from "../../apps/web/src/components/code-editor/load-code-language.ts";

test("the media type names the language before the file name does", () => {
  assertEquals(codeLanguage("text/markdown; charset=utf-8", "a"), "markdown");
  assertEquals(codeLanguage("application/yaml", "a.txt"), "yaml");
  assertEquals(codeLanguage("application/ld+json", "a"), "json");
});

test("an unnamed type falls back to the extension, then plain text", () => {
  assertEquals(codeLanguage("text/plain", "scripts/Check.SH"), "shell");
  assertEquals(
    codeLanguage("application/octet-stream", "a/b.tsx"),
    "typescript",
  );
  assertEquals(codeLanguage("text/plain", "run.py"), "python");
  assertEquals(codeLanguage("text/plain", "notes.v2/README"), "text");
  assertEquals(codeLanguage("text/plain", "LICENSE"), "text");
});

test("a fence names its language by name or extension", () => {
  assertEquals(codeLanguageNamed("bash"), "shell");
  assertEquals(codeLanguageNamed("TypeScript"), "typescript");
  assertEquals(codeLanguageNamed("mermaid"), "text");
  assertEquals(codeLanguageNamed(""), "text");
});

test("every named language loads a parser and plain text loads none", async () => {
  for (const language of CODE_LANGUAGES) {
    assertNotEquals(await loadCodeLanguage(language), null, language);
  }
  assertEquals(await loadCodeLanguage("text"), null);
});
