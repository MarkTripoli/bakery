import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { ArtifactViewer } from "@/components/artifact-viewer";
import { useBakeryApi } from "../../api/context.tsx";
import { skillFileQueryOptions } from "../../api/query.ts";
import { textContent, useMarkdownLabels } from "../../app/text-content.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  isMarkdownFile,
  type ManifestFile,
  skillFileShown,
  skillFileWords,
  withoutFrontMatter,
} from "./skills-state.ts";

export function SkillFileView(
  { versionId, file, instructions = false }: {
    readonly versionId: string;
    readonly file: ManifestFile;
    readonly instructions?: boolean;
  },
) {
  const { translate } = useI18n();
  const markdownLabels = useMarkdownLabels();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const shown = skillFileShown(file);
  const options = skillFileQueryOptions(api, scope, versionId, file.path);
  const bytes = useQuery({ ...options, enabled: shown && options.enabled });
  const cannot = (
    <UI.Text variant="muted">
      {translate("library.skill.files.cannotShow")}
    </UI.Text>
  );
  if (!shown) return cannot;
  if (bytes.isError) {
    return (
      <UI.InlineNotice
        tone="error"
        action={
          <UI.Button
            variant="secondary"
            onClick={() => void bytes.refetch()}
          >
            {translate("library.retry")}
          </UI.Button>
        }
      >
        {translate("library.skill.files.fileError")}
      </UI.InlineNotice>
    );
  }
  if (bytes.data === undefined) {
    return (
      <LoadingArea>
        <UI.Skeleton shape="row" />
      </LoadingArea>
    );
  }
  const words = skillFileWords(bytes.data.content);
  if (words === null) return cannot;
  const shownWords = instructions ? withoutFrontMatter(words) : words;
  if (shownWords.trim() === "") {
    return (
      <UI.Text variant="muted">
        {translate("library.skill.files.empty")}
      </UI.Text>
    );
  }
  if (!isMarkdownFile(file)) {
    return (
      <UI.CodeEditor
        aria-label={translate("library.skill.files.contentsOf", {
          file: file.path,
        })}
        initialText={shownWords}
        key={`${versionId}:${file.path}`}
        language={UI.codeLanguage(file.mediaType, file.path)}
        readOnly
      />
    );
  }
  return (
    <ArtifactViewer
      label={translate("library.skill.files.contents")}
      size="full"
      content={textContent("markdown", shownWords, markdownLabels)}
    />
  );
}
