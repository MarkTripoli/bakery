import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useConnectivity } from "../../app/connectivity.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useRetryStep } from "./use-retry-step.ts";

export function RetryStepButton(
  { runId, taskId, stepId, stepName, onRetried }: {
    readonly runId: string;
    readonly taskId: string;
    readonly stepId: string;
    readonly stepName: string;
    readonly onRetried: () => void;
  },
) {
  const { translate: t } = useI18n();
  const online = useConnectivity() === "online";
  const retry = useRetryStep({ runId, taskId, stepId, onRetried });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-col items-start gap-2">
        <Button
          aria-label={t("tasks.run.retry.forStep", {
            label: retry.isPending
              ? t("tasks.run.retry.busy")
              : t("tasks.run.retry.action"),
            step: stepName,
          })}
          data-retry-step={stepId}
          aria-busy={retry.isPending || undefined}
          disabled={!online || retry.isPending}
          onClick={() => retry.mutate()}
          variant="outline"
        >
          {retry.isPending && (
            <Loader2Icon
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
          )}
          {retry.isPending
            ? t("tasks.run.retry.busy")
            : t("tasks.run.retry.action")}
        </Button>
      </div>
      {retry.isError
        ? (
          <Alert role="alert" variant="destructive">
            <AlertDescription>{t("tasks.run.retry.refused")}</AlertDescription>
          </Alert>
        )
        : null}
    </div>
  );
}
