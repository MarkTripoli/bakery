import { Button } from "@/components/ui/button";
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
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={onClick} variant="outline">{label}</Button>
    </div>
  );
  const openMachines = (label: string) => (
    <div className="flex flex-wrap items-center gap-2">
      <Button asChild variant="outline">
        <a href="/machines" {...IN_NEW_TAB}>
          {label}
          <OpensInNewTab />
        </a>
      </Button>
    </div>
  );
  const canRunOn = (machines: readonly string[]) =>
    t("tasks.run.line.canRunOn", { machines: machines.join(", ") });
  const withMachines = (
    sentence: string,
    machines: readonly string[] | undefined,
  ) =>
    machines === undefined ? sentence : `${sentence} ${canRunOn(machines)}`;
  const noEligibleMachine = (placement: "line" | "detail") => (
    <div data-placement={placement} className="flex flex-col gap-2">
      <p className="text-sm">{t("tasks.run.line.noEligibleMachine")}</p>
      {openMachines(t("tasks.run.action.openMachines"))}
    </div>
  );
  switch (wait.kind) {
    case "queued":
      return (
        <p data-placement="line" className="text-sm">
          {withMachines(t("tasks.run.line.queued"), wait.machines)}
        </p>
      );
    case "stalled":
      return (
        <div data-placement="line" className="flex flex-col gap-2">
          <p className="text-sm">
            {withMachines(
              t("tasks.run.line.stalled", { minutes: wait.minutes }),
              wait.machines,
            )}
          </p>
          {onStartAgain === null
            ? null
            : action(t("tasks.run.action.startAgain"), onStartAgain)}
        </div>
      );
    case "noEligibleMachine":
      return noEligibleMachine("line");
    case "laterStep":
      return wait.machines.length === 0
        ? noEligibleMachine("detail")
        : <p data-placement="detail">{canRunOn(wait.machines)}</p>;
    case "noMachine":
      return (
        <div data-placement="line" className="flex flex-col gap-2">
          <p className="text-sm">{t("tasks.run.line.noCapableMachine")}</p>
          {openMachines(t("tasks.run.action.openMachines"))}
        </div>
      );
    case "slot":
      return (
        <p
          data-placement="line"
          data-ui-region="run-slot-wait"
          className="text-sm"
        >
          {t("tasks.run.line.slotWait", {
            machine: wait.machine,
            place: wait.place,
          })}
        </p>
      );
    case "noSignIn":
      return (
        <div data-placement="line" className="flex flex-col gap-2">
          <p className="text-sm">{t("tasks.run.line.noSignIn")}</p>
          {openMachines(t("tasks.run.action.signIn"))}
        </div>
      );
  }
}
