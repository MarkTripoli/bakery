import type { Language } from "@codemirror/language";

export const CODE_LANGUAGES = [
  "markdown",
  "yaml",
  "json",
  "shell",
  "python",
  "typescript",
  "javascript",
] as const;

export type CodeLanguage = typeof CODE_LANGUAGES[number] | "text";

const BY_MEDIA_TYPE: ReadonlyMap<string, CodeLanguage> = new Map([
  ["text/markdown", "markdown"],
  ["text/x-markdown", "markdown"],
  ["application/yaml", "yaml"],
  ["application/x-yaml", "yaml"],
  ["text/yaml", "yaml"],
  ["text/x-yaml", "yaml"],
  ["application/json", "json"],
  ["text/x-shellscript", "shell"],
  ["application/x-sh", "shell"],
  ["application/x-shellscript", "shell"],
  ["text/x-python", "python"],
  ["application/x-python-code", "python"],
  ["application/typescript", "typescript"],
  ["text/typescript", "typescript"],
  ["application/javascript", "javascript"],
  ["text/javascript", "javascript"],
]);

const BY_EXTENSION: ReadonlyMap<string, CodeLanguage> = new Map([
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["json", "json"],
  ["sh", "shell"],
  ["bash", "shell"],
  ["zsh", "shell"],
  ["shell", "shell"],
  ["py", "python"],
  ["python", "python"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["typescript", "typescript"],
  ["js", "javascript"],
  ["jsx", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["javascript", "javascript"],
]);

export function codeLanguageNamed(name: string): CodeLanguage {
  return BY_EXTENSION.get(name.toLowerCase()) ?? "text";
}

export function codeLanguage(mediaType: string, path: string): CodeLanguage {
  const type = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  const known = BY_MEDIA_TYPE.get(type) ??
    (type.endsWith("+json") ? "json" : undefined);
  if (known) return known;
  const file = path.slice(path.lastIndexOf("/") + 1);
  const dot = file.lastIndexOf(".");
  return dot < 0 ? "text" : codeLanguageNamed(file.slice(dot + 1));
}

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
