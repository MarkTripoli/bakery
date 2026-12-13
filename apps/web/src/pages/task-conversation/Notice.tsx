import type { ReactNode } from "react";
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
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
  role?: "alert" | "status" | "none";
  id?: string;
  "data-ui-region"?: string;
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
      <AlertDescription className="text-current">{children}</AlertDescription>
      {action ? <AlertAction className="top-1.5">{action}</AlertAction> : null}
    </Alert>
  );
}
