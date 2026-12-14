import { useId } from "react";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type PlanningOnlyControl = Readonly<{
  on: boolean;
  disabled: boolean;
  runCurrent: boolean;
  onChange: (value: boolean) => void;
}>;

export function planningOnlyHintKey(on: boolean, runCurrent: boolean) {
  if (on) {
    return runCurrent
      ? "tasks.conversation.stage.planningOnlyHint.onRunning"
      : "tasks.conversation.stage.planningOnlyHint.on";
  }
  return runCurrent
    ? "tasks.conversation.stage.planningOnlyHint.offRunning"
    : "tasks.conversation.stage.planningOnlyHint.off";
}

export function PlanningOnlyItem(
  { control }: Readonly<{ control: PlanningOnlyControl }>,
) {
  const { translate: t } = useI18n();
  const id = useId();
  return (
    <DropdownMenuCheckboxItem
      inset
      checked={control.on}
      disabled={control.disabled}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-hint`}
      data-ui-region="planning-only"
      className="items-start pointer-coarse:min-h-11"
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(value) => control.onChange(value === true)}
    >
      <span className="flex flex-col gap-0.5">
        <span id={`${id}-label`}>
          {t("tasks.conversation.stage.planningOnly")}
        </span>
        <span
          id={`${id}-hint`}
          className="text-xs leading-snug text-muted-foreground"
        >
          {t(planningOnlyHintKey(control.on, control.runCurrent))}
        </span>
      </span>
    </DropdownMenuCheckboxItem>
  );
}
