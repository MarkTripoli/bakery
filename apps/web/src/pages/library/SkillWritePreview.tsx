import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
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
    <UI.HelpTip
      closeLabel={translate("core.actions.close")}
      label={translate("library.skills.editor.keys.label")}
    >
      {translate("library.skills.editor.keys.help")}
    </UI.HelpTip>
  );
  const parts = skillPreviewParts(text);
  const previewCut = parts.body.length > SKILL_PREVIEW_CHARACTERS;
  const shownBody = fittingStart(parts.body, SKILL_PREVIEW_CHARACTERS);
  const preview = text.trim() === ""
    ? (
      <UI.Text variant="muted">
        {translate("library.skills.editor.preview.empty")}
      </UI.Text>
    )
    : (
      <UI.Stack gap="compact">
        {parts.fields.length === 0 ? null : (
          <UI.DescriptionList
            data-testid="skill-editor-preview-front-matter"
            labels="quiet"
          >
            {parts.fields.map((field) => (
              <UI.DescriptionItem
                description={field.value}
                key={field.key}
                title={field.key === "name"
                  ? translate("library.skills.editor.fields.name.label")
                  : field.key === "description"
                  ? translate("library.skills.editor.fields.description.label")
                  : field.key}
              />
            ))}
          </UI.DescriptionList>
        )}
        {previewCut
          ? (
            <UI.Text variant="muted" data-testid="skill-editor-preview-cut">
              {translate("library.skills.editor.preview.cut", {
                limit: SKILL_PREVIEW_CHARACTERS,
              })}
            </UI.Text>
          )
          : null}
        {shownBody.trim() === "" ? null : (
          <ArtifactViewer
            content={textContent("markdown", shownBody, labels)}
            label={translate("library.skills.editor.preview")}
            size="full"
          />
        )}
      </UI.Stack>
    );
  if (wide) {
    return (
      <UI.Inline variant="split">
        <UI.Stack gap="compact">
          <UI.Inline data-hung-tip gap="compact">
            <UI.Text variant="strong">
              {translate("library.skills.editor.write")}
            </UI.Text>
            {keys}
          </UI.Inline>
          {children}
        </UI.Stack>
        <UI.Stack gap="compact" data-testid="skill-editor-preview">
          <UI.Text variant="strong">
            {translate("library.skills.editor.preview")}
          </UI.Text>
          {preview}
        </UI.Stack>
      </UI.Inline>
    );
  }
  return (
    <UI.Stack gap="compact">
      <UI.Inline gap="compact">
        <UI.SegmentedControl
          aria-label={translate("library.skills.editor.mode")}
          name="skill-file-mode"
          onChange={(value) =>
            onModeChange(value === "preview" ? "preview" : "write")}
          options={[
            { value: "write", label: translate("library.skills.editor.write") },
            {
              value: "preview",
              label: translate("library.skills.editor.preview"),
            },
          ]}
          value={mode}
          variant="inline"
        />
        {mode === "write" ? keys : null}
      </UI.Inline>
      <UI.Stack gap="none" hidden={mode !== "write"}>{children}</UI.Stack>
      {mode === "preview"
        ? (
          <UI.Stack gap="none" data-testid="skill-editor-preview">
            {preview}
          </UI.Stack>
        )
        : null}
    </UI.Stack>
  );
}
