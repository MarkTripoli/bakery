import type { FormEventHandler, ReactNode } from "react";
import {
  CircleAlertIcon,
  InfoIcon,
  MoonIcon,
  SunIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { LogoMark, useTheme } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useI18n } from "../../i18n/I18nProvider.tsx";

function AuthThemeButton() {
  const { translate } = useI18n();
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  const Icon = dark ? MoonIcon : SunIcon;
  return (
    <Button
      aria-label={translate("auth.theme.toggle")}
      aria-pressed={dark}
      className="size-11 text-muted-foreground"
      onClick={() => setTheme(dark ? "light" : "dark")}
      size="icon-lg"
      type="button"
      variant="ghost"
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}

export function AuthFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div
      className="flex min-h-dvh flex-col bg-muted/40 pb-12 font-sans text-foreground antialiased dark:bg-background"
      data-slot="auth-frame"
    >
      <header
        className="flex min-h-14 w-full items-center justify-end px-4"
        data-slot="auth-header"
      >
        <AuthThemeButton />
      </header>
      <main className="m-auto flex w-full max-w-[25rem] min-w-0 flex-col gap-6 px-4 wrap-anywhere">
        <div
          className="flex items-center justify-center gap-2.5 text-base font-semibold"
          data-slot="auth-brand"
        >
          <LogoMark variant="rail" />
          <span aria-hidden="true">Bakery</span>
        </div>
        <Card className="[--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
          <CardContent className="gap-5">{children}</CardContent>
        </Card>
      </main>
    </div>
  );
}

export function AuthHeading(
  { description, title, ...props }: {
    readonly title: ReactNode;
    readonly description: ReactNode;
    readonly "data-testid"?: string;
  },
) {
  return (
    <div className="flex flex-col gap-1.5 text-center" {...props}>
      <h1
        className="text-xl font-semibold tracking-tight text-balance outline-none"
        tabIndex={-1}
      >
        {title}
      </h1>
      <p className="text-sm text-balance text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

export function AuthDivider(
  { label, ...props }: {
    readonly label: string;
    readonly "data-testid"?: string;
  },
) {
  return (
    <div
      aria-label={label}
      aria-orientation="horizontal"
      className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      role="separator"
      {...props}
    >
      <span aria-hidden="true">{label}</span>
    </div>
  );
}

export function AuthStack(
  { children, ...props }: {
    readonly children: ReactNode;
    readonly "data-testid"?: string;
  },
) {
  return <div className="flex flex-col gap-5" {...props}>{children}</div>;
}

export function AuthLoading(
  { title, ...props }: {
    readonly title: string;
    readonly "data-testid"?: string;
  },
) {
  return (
    <AuthStack {...props}>
      <h1
        className="text-center text-xl font-semibold tracking-tight outline-none"
        tabIndex={-1}
      >
        {title}
      </h1>
      <Skeleton className="h-4 w-full" />
    </AuthStack>
  );
}

export function AuthForm(
  { children, onSubmit }: {
    readonly children: ReactNode;
    readonly onSubmit: FormEventHandler<HTMLFormElement>;
  },
) {
  return (
    <form className="flex flex-col gap-5" noValidate onSubmit={onSubmit}>
      {children}
    </form>
  );
}

export function AuthFooter({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

const TONE = {
  information: "border-border bg-muted/50 text-foreground",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100",
  error: "border-destructive/30 bg-destructive/10 text-destructive",
} as const;

const ICON = {
  information: InfoIcon,
  warning: TriangleAlertIcon,
  error: CircleAlertIcon,
} as const;

export type AuthNoticeTone = keyof typeof TONE;

export function AuthNotice(
  { children, tone, ...props }: {
    readonly tone: AuthNoticeTone;
    readonly children: ReactNode;
    readonly "data-testid"?: string;
  },
) {
  const Icon = ICON[tone];
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm",
        TONE[tone],
      )}
      data-slot="auth-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
      {...props}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
