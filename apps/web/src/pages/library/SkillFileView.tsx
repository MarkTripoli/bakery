import { useQuery } from "@tanstack/react-query";
import { CodeEditor } from "@/components/code-editor";
import { codeLanguage } from "@/lib/code-language";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactViewer } from "@/components/artifact-viewer";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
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
    <p className="text-sm text-foreground/70">
      {translate("library.skill.files.cannotShow")}
    </p>
  );
  if (!shown) return cannot;
  if (bytes.isError) {
    return (
      <ArtifactNotice
        tone="error"
        action={
          <Button
            variant="outline"
            type="button"
            onClick={() => void bytes.refetch()}
          >
            {translate("library.retry")}
          </Button>
        }
      >
        {translate("library.skill.files.fileError")}
      </ArtifactNotice>
    );
  }
  if (bytes.data === undefined) {
    return (
      <LoadingArea>
        <Skeleton className="h-9 w-full" />
      </LoadingArea>
    );
  }
  const words = skillFileWords(bytes.data.content);
  if (words === null) return cannot;
  const shownWords = instructions ? withoutFrontMatter(words) : words;
  if (shownWords.trim() === "") {
    return (
      <p className="text-sm text-foreground/70">
        {translate("library.skill.files.empty")}
      </p>
    );
  }
  if (!isMarkdownFile(file)) {
    return (
      <CodeEditor
        aria-label={translate("library.skill.files.contentsOf", {
          file: file.path,
        })}
        initialText={shownWords}
        key={`${versionId}:${file.path}`}
        language={codeLanguage(file.mediaType, file.path)}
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
