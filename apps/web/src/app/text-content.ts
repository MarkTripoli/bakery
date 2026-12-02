import type * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function useMarkdownLabels(): UI.MarkdownLabels {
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
  labels: UI.MarkdownLabels,
  cut?: boolean,
  language?: UI.CodeLanguage,
): UI.ArtifactViewerContent {
  if (kind === "markdown") return { kind, text, cut, labels };
  return kind === "text" ? { kind, text, cut, language } : { kind, text, cut };
}
