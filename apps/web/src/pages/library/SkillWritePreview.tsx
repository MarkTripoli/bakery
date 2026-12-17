import type { ReactNode } from "react";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { HelpTip } from "@/components/help-tip";
import { ArtifactViewer } from "@/components/artifact-viewer";
import { textContent, useMarkdownLabels } from "../../app/text-content.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { skillPreviewParts } from "./skill-preview.ts";
import { fittingStart } from "../../lib/fitting-start.ts";

export type SkillFileMode = "write" | "preview";

export const SKILL_PREVIEW_CHARACTERS = 100_000;

export function SkillWritePreview(
  { text, wide, mode, onModeChange, children }: {
    readonly text: string;
    readonly wide: boolean;
    readonly mode: SkillFileMode;
    readonly onModeChange: (mode: SkillFileMode) => void;
    readonly children: ReactNode;
  },
) {
  const { translate } = useI18n();
  const labels = useMarkdownLabels();
  const keys = (
    <HelpTip
      label={translate("library.skills.editor.keys.label")}
    >
      {translate("library.skills.editor.keys.help")}
    </HelpTip>
  );
  const parts = skillPreviewParts(text);
  const previewCut = parts.body.length > SKILL_PREVIEW_CHARACTERS;
  const shownBody = fittingStart(parts.body, SKILL_PREVIEW_CHARACTERS);
  const preview = text.trim() === ""
    ? (
      <p className="text-sm text-foreground/70">
        {translate("library.skills.editor.preview.empty")}
      </p>
    )
    : (
      <div className="flex min-w-0 flex-col gap-2">
        {parts.fields.length === 0 ? null : (
          <DescriptionList
            data-testid="skill-editor-preview-front-matter"
            labels="quiet"
          >
            {parts.fields.map((field) => (
              <DescriptionItem
                description={field.value}
                key={field.key}
                title={field.key === "name"
                  ? translate("library.skills.editor.fields.name.label")
                  : field.key === "description"
                  ? translate("library.skills.editor.fields.description.label")
                  : field.key}
              />
            ))}
          </DescriptionList>
        )}
        {previewCut
          ? (
            <p
              className="text-sm text-foreground/70"
              data-testid="skill-editor-preview-cut"
            >
              {translate("library.skills.editor.preview.cut", {
                limit: SKILL_PREVIEW_CHARACTERS,
              })}
            </p>
          )
          : null}
        {shownBody.trim() === "" ? null : (
          <ArtifactViewer
            content={textContent("markdown", shownBody, labels)}
            label={translate("library.skills.editor.preview")}
            size="full"
          />
        )}
      </div>
    );
  if (wide) {
    return (
      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <div data-hung-tip className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">
              {translate("library.skills.editor.write")}
            </p>
            {keys}
          </div>
          {children}
        </div>
        <div
          className="flex min-w-0 flex-col gap-2"
          data-testid="skill-editor-preview"
        >
          <p className="text-sm font-medium">
            {translate("library.skills.editor.preview")}
          </p>
          {preview}
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          aria-label={translate("library.skills.editor.mode")}
          type="single"
          variant="outline"
          value={mode}
          onValueChange={(value) => {
            if (value === "") return;
            onModeChange(value === "preview" ? "preview" : "write");
          }}
        >
          <ToggleGroupItem value="write">
            {translate("library.skills.editor.write")}
          </ToggleGroupItem>
          <ToggleGroupItem value="preview">
            {translate("library.skills.editor.preview")}
          </ToggleGroupItem>
        </ToggleGroup>
        {mode === "write" ? keys : null}
      </div>
      <div className={mode === "write" ? "flex flex-col" : "hidden"}>
        {children}
      </div>
      {mode === "preview"
        ? (
          <div className="flex flex-col" data-testid="skill-editor-preview">
            {preview}
          </div>
        )
        : null}
    </div>
  );
}
