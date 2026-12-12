import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { blankEntry } from "./options.ts";
import { RULE_NAME, type RuleKey, summarize } from "./presentation.ts";

type AddRuleDialogProps = {
  readonly open: boolean;
  readonly missing: readonly RuleKey[];
  readonly onSelect: (ruleKey: RuleKey) => void;
  readonly onClose: () => void;
};

export function AddRuleDialog(
  { open, missing, onSelect, onClose }: AddRuleDialogProps,
) {
  const { translate } = useI18n();
  return (
    <UI.Dialog
      data-testid="org-rules-add-dialog"
      footer={
        <UI.Inline gap="compact" variant="end">
          <UI.Button onClick={onClose} type="button" variant="quiet">
            {translate("settings.repositoryRules.editor.cancel")}
          </UI.Button>
        </UI.Inline>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      title={translate("settings.repositoryRules.add.title")}
      variant="form"
    >
      <UI.Stack gap="compact">
        <UI.Text variant="muted">
          {translate("settings.repositoryRules.add.lead")}
        </UI.Text>
        <UI.Menu
          aria-label={translate("settings.repositoryRules.add.menu")}
          items={missing.map((key) => ({
            id: key,
            label: (
              <UI.Stack gap="none">
                <UI.Text>{translate(RULE_NAME[key])}</UI.Text>
                <UI.Text variant="caption">
                  {summarize(blankEntry(key), translate)}
                </UI.Text>
              </UI.Stack>
            ),
          }))}
          onSelect={(key) => onSelect(key as RuleKey)}
        />
      </UI.Stack>
    </UI.Dialog>
  );
}
