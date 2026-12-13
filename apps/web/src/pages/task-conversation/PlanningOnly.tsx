import * as UI from "@bakery/ui";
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

export function PlanningOnlySwitch(
  { control }: Readonly<{ control: PlanningOnlyControl }>,
) {
  const { translate: t } = useI18n();
  return (
    <UI.Stack gap="tight" data-ui-region="planning-only">
      <UI.Switch
        aria-describedby="planning-only-hint"
        checked={control.on}
        disabled={control.disabled}
        onChange={(event) => control.onChange(event.currentTarget.checked)}
      >
        {t("tasks.conversation.stage.planningOnly")}
      </UI.Switch>
      <UI.Text id="planning-only-hint" variant="hint">
        {t(planningOnlyHintKey(control.on, control.runCurrent))}
      </UI.Text>
    </UI.Stack>
  );
}
