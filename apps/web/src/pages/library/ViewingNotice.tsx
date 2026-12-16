import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function ViewingNotice(
  { version, backLabel, onBack, onUse }: {
    readonly version: number;
    readonly backLabel: string;
    readonly onBack: () => void;
    readonly onUse: (() => void) | null;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.InlineNotice
      data-testid="editor-viewing"
      role="status"
      tone="information"
    >
      <UI.Stack gap="compact">
        <UI.Text>
          {translate("library.editor.view.notice", { version })}
        </UI.Text>
        <UI.Inline gap="compact">
          <UI.Button onClick={onBack} variant="secondary">
            {backLabel}
          </UI.Button>
          {onUse === null
            ? null
            : (
              <UI.Button onClick={onUse} variant="secondary">
                {translate("library.workflow.versions.use")}
              </UI.Button>
            )}
        </UI.Inline>
      </UI.Stack>
    </UI.InlineNotice>
  );
}
