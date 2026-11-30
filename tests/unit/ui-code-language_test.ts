import { assertEquals, assertNotEquals } from "@std/assert";
import {
  CODE_LANGUAGES,
  codeLanguage,
  codeLanguageNamed,
  loadCodeLanguage,
} from "../../packages/ui/src/code-language.ts";

Deno.test("the media type names the language before the file name does", () => {
  assertEquals(codeLanguage("text/markdown; charset=utf-8", "a"), "markdown");
  assertEquals(codeLanguage("application/yaml", "a.txt"), "yaml");
  assertEquals(codeLanguage("application/ld+json", "a"), "json");
});

Deno.test("an unnamed type falls back to the extension, then plain text", () => {
  assertEquals(codeLanguage("text/plain", "scripts/Check.SH"), "shell");
  assertEquals(
    codeLanguage("application/octet-stream", "a/b.tsx"),
    "typescript",
  );
  assertEquals(codeLanguage("text/plain", "run.py"), "python");
  assertEquals(codeLanguage("text/plain", "notes.v2/README"), "text");
  assertEquals(codeLanguage("text/plain", "LICENSE"), "text");
});

Deno.test("a fence names its language by name or extension", () => {
  assertEquals(codeLanguageNamed("bash"), "shell");
  assertEquals(codeLanguageNamed("TypeScript"), "typescript");
  assertEquals(codeLanguageNamed("mermaid"), "text");
  assertEquals(codeLanguageNamed(""), "text");
});

Deno.test("every named language loads a parser and plain text loads none", async () => {
  for (const language of CODE_LANGUAGES) {
    assertNotEquals(await loadCodeLanguage(language), null, language);
  }
  assertEquals(await loadCodeLanguage("text"), null);
});
