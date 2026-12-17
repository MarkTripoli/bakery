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
import { Toaster, toastTone } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { type AppToastTone, presentToast } from "./app-toast-lifecycle.ts";

const ICON = {
  success: CircleCheckIcon,
  information: InfoIcon,
  warning: TriangleAlertIcon,
  error: CircleAlertIcon,
} as const satisfies Record<AppToastTone, unknown>;

export type { AppToastTone };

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
  const hasAction = actionLabel !== undefined;
  const clear = useRef<() => void>(() => undefined);
  useEffect(() => {
    const Icon = ICON[tone];
    const render = () => (
      <div
        data-slot="toast"
        data-tone={tone}
        data-testid={testId}
        role={tone === "error" ? "alert" : "status"}
        className={cn(
          "flex w-full items-start gap-3 rounded-lg border p-3 font-sans text-sm shadow-lg",
          toastTone[tone],
        )}
      >
        <Icon
          aria-hidden="true"
          data-slot="toast-icon"
          className="mt-0.5 size-4 shrink-0"
        />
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
    );
    clear.current = presentToast(toast, {
      id,
      tone,
      hasAction,
      render,
      onDismiss: () => live.current.onDismiss(),
    });
  }, [id, message, tone, actionLabel, hasAction, dismissLabel, testId]);
  useEffect(() => () => clear.current(), []);
  return null;
}
