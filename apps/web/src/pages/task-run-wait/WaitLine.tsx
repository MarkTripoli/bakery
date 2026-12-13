import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { RunWait } from "./run-wait.ts";

export function WaitLine(
  { wait, onStartAgain }: {
    readonly wait: RunWait;
    readonly onStartAgain: (() => void) | null;
  },
) {
  const { translate: t } = useI18n();
  const navigate = useNavigate();
  const action = (label: string, onClick: () => void) => (
    <UI.Inline>
      <UI.Button onClick={onClick} variant="outline">{label}</UI.Button>
    </UI.Inline>
  );
  const openMachines = () => void navigate({ to: "/machines" });
  switch (wait.kind) {
    case "queued":
      return (
        <UI.Text data-placement="line">{t("tasks.run.line.queued")}</UI.Text>
      );
    case "stalled":
      return (
        <UI.Stack data-placement="line" gap="compact">
          <UI.Text>
            {t("tasks.run.line.stalled", { minutes: wait.minutes })}
          </UI.Text>
          {onStartAgain === null
            ? null
            : action(t("tasks.run.action.startAgain"), onStartAgain)}
        </UI.Stack>
      );
    case "noMachine":
      return (
        <UI.Stack data-placement="line" gap="compact">
          <UI.Text>{t("tasks.run.line.noCapableMachine")}</UI.Text>
          {action(t("tasks.run.action.openMachines"), openMachines)}
        </UI.Stack>
      );
    case "noSignIn":
      return (
        <UI.Stack data-placement="line" gap="compact">
          <UI.Text>{t("tasks.run.line.noSignIn")}</UI.Text>
          {action(t("tasks.run.action.signIn"), openMachines)}
        </UI.Stack>
      );
  }
}
