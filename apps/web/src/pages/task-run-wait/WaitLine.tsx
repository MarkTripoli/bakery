import * as UI from "@bakery/ui";
import { IN_NEW_TAB, OpensInNewTab } from "../task-tools/elsewhere.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { RunWait } from "./run-wait.ts";

export function WaitLine(
  { wait, onStartAgain }: {
    readonly wait: RunWait;
    readonly onStartAgain: (() => void) | null;
  },
) {
  const { translate: t } = useI18n();
  const action = (label: string, onClick: () => void) => (
    <UI.Inline>
      <UI.Button onClick={onClick} variant="secondary">{label}</UI.Button>
    </UI.Inline>
  );
  const openMachines = (label: string) => (
    <UI.Inline>
      <UI.Link variant="button" href="/machines" {...IN_NEW_TAB}>
        {label}
        <OpensInNewTab />
      </UI.Link>
    </UI.Inline>
  );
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
          {openMachines(t("tasks.run.action.openMachines"))}
        </UI.Stack>
      );
    case "noSignIn":
      return (
        <UI.Stack data-placement="line" gap="compact">
          <UI.Text>{t("tasks.run.line.noSignIn")}</UI.Text>
          {openMachines(t("tasks.run.action.signIn"))}
        </UI.Stack>
      );
  }
}
