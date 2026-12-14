import { useEffect, useId, useRef } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";

const SHORT_DISPLAY_MS = 6000;
const ACTION_DISPLAY_MS = 10000;

const ICON = {
  success: CircleCheckIcon,
  information: InfoIcon,
  warning: TriangleAlertIcon,
  error: CircleAlertIcon,
} as const;

export type AppToastTone = keyof typeof ICON;

export type AppToastProps = Readonly<{
  message: string;
  dismissLabel: string;
  onDismiss: () => void;
  tone?: AppToastTone;
  action?: Readonly<{ label: string; onClick: () => void }>;
  "data-testid"?: string;
}>;

export function AppToaster() {
  return (
    <Toaster
      position="bottom-center"
      offset={{ bottom: "1.5rem" }}
      mobileOffset={{ bottom: "calc(4.75rem + env(safe-area-inset-bottom))" }}
    />
  );
}

function displayMs(tone: AppToastTone, hasAction: boolean) {
  if (hasAction) return ACTION_DISPLAY_MS;
  return tone === "success" || tone === "information"
    ? SHORT_DISPLAY_MS
    : Number.POSITIVE_INFINITY;
}

export function AppToast(
  {
    message,
    dismissLabel,
    onDismiss,
    tone = "information",
    action,
    "data-testid": testId,
  }: AppToastProps,
) {
  const id = useId();
  const live = useRef({ action, onDismiss });
  live.current = { action, onDismiss };
  const actionLabel = action?.label;
  const duration = displayMs(tone, actionLabel !== undefined);
  useEffect(() => {
    const Icon = ICON[tone];
    toast.custom(() => (
      <div
        data-slot="toast"
        data-tone={tone}
        data-testid={testId}
        role={tone === "error" ? "alert" : "status"}
        className="flex w-full items-start gap-3 rounded-lg border bg-popover p-3 font-sans text-sm text-popover-foreground shadow-lg"
      >
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div
          data-slot="toast-content"
          className="flex min-w-0 flex-1 flex-col items-start gap-2"
        >
          <p className="break-words">{message}</p>
          {actionLabel === undefined ? null : (
            <Button
              size="sm"
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => live.current.action?.onClick()}
            >
              {actionLabel}
            </Button>
          )}
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={dismissLabel}
          className="pointer-coarse:size-11"
          onClick={() => live.current.onDismiss()}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
    ), {
      id,
      duration,
      onAutoClose: () => live.current.onDismiss(),
    });
  }, [id, message, tone, actionLabel, duration, dismissLabel, testId]);
  useEffect(() => () => {
    toast.dismiss(id);
  }, [id]);
  return null;
}
