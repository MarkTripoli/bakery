import type { Language } from "@codemirror/language";
import { CODE_LANGUAGES, type CodeLanguage } from "@/lib/code-language";

export { codeLanguageNamed } from "@/lib/code-language";

const LOADERS: Readonly<
  Record<typeof CODE_LANGUAGES[number], () => Promise<Language>>
> = {
  markdown: async () => {
    const [{ markdownLanguage }, { yamlFrontmatter }, { LanguageSupport }] =
      await Promise.all([
        import("@codemirror/lang-markdown"),
        import("@codemirror/lang-yaml"),
        import("@codemirror/language"),
      ]);
    return yamlFrontmatter({
      content: new LanguageSupport(markdownLanguage),
    }).language;
  },
  yaml: async () => (await import("@codemirror/lang-yaml")).yamlLanguage,
  json: async () => (await import("@codemirror/lang-json")).jsonLanguage,
  shell: async () => {
    const [{ StreamLanguage }, { shell }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/shell"),
    ]);
    return StreamLanguage.define(shell);
  },
  python: async () => (await import("@codemirror/lang-python")).pythonLanguage,
  typescript: async () =>
    (await import("@codemirror/lang-javascript")).typescriptLanguage,
  javascript: async () =>
    (await import("@codemirror/lang-javascript")).javascriptLanguage,
};

export async function loadCodeLanguage(
  language: CodeLanguage,
): Promise<Language | null> {
  if (language === "text") return null;
  try {
    return await LOADERS[language]();
  } catch {
    return null;
  }
}
