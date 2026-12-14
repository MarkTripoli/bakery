import type { ReactNode } from "react";
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";

const TONE = {
  information: "border-border bg-muted/50 text-foreground",
  neutral: "border-border bg-muted/50 text-foreground",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
} as const;

export type NoticeTone = keyof typeof TONE;

export type NoticeProps = Readonly<{
  tone?: NoticeTone;
  action?: ReactNode;
  children: ReactNode;
  role?: "alert" | "status" | "note" | "none";
  id?: string;
  "data-ui-region"?: string;
  "data-testid"?: string;
}>;

export function Notice(
  { action, children, role, tone = "information", ...rest }: NoticeProps,
) {
  const Icon = tone === "error"
    ? CircleAlertIcon
    : tone === "warning"
    ? TriangleAlertIcon
    : InfoIcon;
  return (
    <Alert
      role={role ?? (tone === "error" ? "alert" : "status")}
      data-tone={tone}
      className={cn("py-2.5", TONE[tone])}
      {...rest}
    >
      <Icon aria-hidden="true" />
      <div className="col-start-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <AlertDescription className="min-w-40 flex-1 text-current">
          {children}
        </AlertDescription>
        {action
          ? (
            <div data-slot="notice-action" className="-my-1 shrink-0">
              {action}
            </div>
          )
          : null}
      </div>
    </Alert>
  );
}
