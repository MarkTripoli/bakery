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
  switch (wait.kind) {
    case "queued":
      return (
        <UI.Text data-placement="line">
          {wait.machine === null
            ? t("tasks.run.line.queued")
            : t("tasks.run.line.queuedFor", { machine: wait.machine.name })}
        </UI.Text>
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
          {action(
            t("tasks.run.action.openMachines"),
            () => void navigate({ to: "/machines" }),
          )}
        </UI.Stack>
      );
    case "noSignIn": {
      const machine = wait.machine;
      return (
        <UI.Stack data-placement="line" gap="compact">
          <UI.Text>
            {machine === null
              ? t("tasks.run.line.noSignIn")
              : t("tasks.run.line.noSignInOn", { machine: machine.name })}
          </UI.Text>
          {machine === null
            ? action(
              t("tasks.run.action.signIn"),
              () => void navigate({ to: "/machines" }),
            )
            : action(
              t("tasks.run.action.signInOn", { machine: machine.name }),
              () =>
                void navigate({
                  to: "/machines/$machineId/accounts",
                  params: { machineId: machine.id },
                }),
            )}
        </UI.Stack>
      );
    }
  }
}
