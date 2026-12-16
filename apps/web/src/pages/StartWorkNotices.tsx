import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { StartRefusal } from "./StartWorkDialog.tsx";

type NoticeTone = "success" | "warning" | "error";

const TONE_CLASS: Readonly<Record<NoticeTone, string>> = {
  success: "border-success/40 text-success",
  warning: "border-warning/40 text-warning",
  error: "border-destructive/40 text-destructive",
};

function StartNotice(
  { tone, action, children }: {
    readonly tone: NoticeTone;
    readonly action?: ReactNode;
    readonly children: ReactNode;
  },
) {
  const Icon = tone === "success" ? CircleCheckIcon : CircleAlertIcon;
  return (
    <div data-start-notice="true" tabIndex={-1}>
      <Alert
        className={cn("items-center", TONE_CLASS[tone])}
        data-tone={tone}
        role={tone === "success" ? "status" : "alert"}
      >
        <Icon aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3 text-current">
          <span>{children}</span>
          {action}
        </AlertDescription>
      </Alert>
    </div>
  );
}

export function StartWorkNotices(
  { number, onDismiss, refusal, started }: {
    readonly number: number | null;
    readonly onDismiss: () => void;
    readonly refusal: StartRefusal | null;
    readonly started: boolean;
  },
) {
  const { translate } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  if (started) {
    return (
      <StartNotice
        tone="success"
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void navigate({ to: "/tasks" })}
          >
            {translate("issues.start.openTasks" as never)}
          </Button>
        }
      >
        {translate("issues.start.started" as never, { number: number ?? "" })}
      </StartNotice>
    );
  }
  if (refusal === null) return null;
  if (refusal === "changed") {
    return (
      <StartNotice
        tone="warning"
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onDismiss();
              void queryClient.invalidateQueries({ queryKey: ["protected"] });
            }}
          >
            {translate("issues.refused.reload" as never)}
          </Button>
        }
      >
        {translate("issues.refused.changed" as never)}
      </StartNotice>
    );
  }
  return (
    <StartNotice
      tone={refusal === "failed" || refusal === "notAllowed"
        ? "error"
        : "warning"}
    >
      {translate(`issues.refused.${refusal}` as never)}
    </StartNotice>
  );
}
