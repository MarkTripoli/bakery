import type { MarkdownLabels } from "../components/markdown-preview.tsx";
import type { CodeLanguage } from "../lib/code-language.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

type TextBody = { readonly text: string; readonly cut?: boolean };

export type TextViewerContent =
  | TextBody & { readonly kind: "patch" | "log" }
  | TextBody & { readonly kind: "text"; readonly language?: CodeLanguage }
  | TextBody & { readonly kind: "markdown"; readonly labels: MarkdownLabels };

export function useMarkdownLabels(): MarkdownLabels {
  const { translate } = useI18n();
  return {
    htmlAsText: translate("artifact.markdown.htmlAsText"),
    image: (name) =>
      name
        ? translate("artifact.markdown.image", { name })
        : translate("artifact.markdown.imageUnnamed"),
    code: translate("artifact.markdown.code"),
    name: translate("artifact.markdown.name"),
    description: translate("artifact.markdown.description"),
  };
}

export function textContent(
  kind: "text" | "markdown" | "patch" | "log",
  text: string,
  labels: MarkdownLabels,
  cut?: boolean,
  language?: CodeLanguage,
): TextViewerContent {
  if (kind === "markdown") return { kind, text, cut, labels };
  return kind === "text" ? { kind, text, cut, language } : { kind, text, cut };
}
