import { useId } from "react";
import { ListTodoIcon } from "lucide-react";
import { Toggle } from "@/components/ui/toggle";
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

export function PlanningOnlyToggle(
  { control }: Readonly<{ control: PlanningOnlyControl }>,
) {
  const { translate: t } = useI18n();
  const id = useId();
  const hint = t(planningOnlyHintKey(control.on, control.runCurrent));
  return (
    <>
      <Toggle
        size="sm"
        variant="outline"
        pressed={control.on}
        disabled={control.disabled}
        aria-describedby={`${id}-hint`}
        title={hint}
        data-ui-region="planning-only"
        className="rounded-full px-3 text-xs text-muted-foreground data-[state=on]:text-foreground pointer-coarse:h-11"
        onPressedChange={control.onChange}
      >
        <ListTodoIcon aria-hidden="true" />
        {t("tasks.conversation.stage.planningOnly")}
      </Toggle>
      <span id={`${id}-hint`} className="sr-only">{hint}</span>
    </>
  );
}
