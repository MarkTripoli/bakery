import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
    <Dialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        data-testid="org-rules-add-dialog"
      >
        <DialogHeader>
          <DialogTitle>{translate("settings.repositoryRules.add.title")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {translate("settings.repositoryRules.add.lead")}
          </p>
          <nav aria-label={translate("settings.repositoryRules.add.menu")}>
            <ul className="flex flex-col gap-1">
              {missing.map((key) => (
                <li key={key}>
                  <button
                    className="flex w-full flex-col items-start rounded-md px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                    onClick={() => onSelect(key)}
                    type="button"
                  >
                    <span className="text-sm">{translate(RULE_NAME[key])}</span>
                    <span className="text-xs text-muted-foreground">
                      {summarize(blankEntry(key), translate)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="ghost">
            {translate("settings.repositoryRules.editor.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
