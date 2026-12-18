import type { FormEventHandler, ReactNode } from "react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  InfoIcon,
  type LucideIcon,
  MoonIcon,
  SunIcon,
  TriangleAlertIcon,
  UserIcon,
} from "lucide-react";
import { LogoMark } from "@/components/brand/logo-mark";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useTheme } from "../../app/theme-provider.tsx";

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
      className="flex min-h-dvh flex-col bg-background pb-[calc(3rem+env(safe-area-inset-bottom))] font-sans text-foreground antialiased"
      data-slot="auth-frame"
    >
      <header
        className="flex min-h-14 w-full items-center justify-end px-4"
        data-slot="auth-header"
      >
        <AuthThemeButton />
      </header>
      <main className="m-auto flex w-full max-w-104 min-w-0 flex-col gap-7 px-4 wrap-anywhere md:px-6">
        <div
          className="flex items-center justify-center gap-3 text-xl font-semibold"
          data-slot="auth-brand"
        >
          <LogoMark />
          <span aria-hidden="true">Bakery</span>
        </div>
        <Card className="rounded-xl [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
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
        className="text-2xl font-semibold tracking-tight text-balance outline-none"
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
  { action, children, tone, ...props }: {
    readonly tone: AuthNoticeTone;
    readonly children: ReactNode;
    readonly action?: ReactNode;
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
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2.5">
        <div className="min-w-0">{children}</div>
        {action}
      </div>
    </div>
  );
}

export function AuthText(
  { children, ...props }: {
    readonly children: ReactNode;
    readonly id?: string;
  },
) {
  return (
    <p className="text-center text-sm text-muted-foreground" {...props}>
      {children}
    </p>
  );
}

export function AuthActions({ children }: { readonly children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3">{children}</div>;
}

export function AuthHiddenHeading(
  { children, id }: { readonly children: ReactNode; readonly id: string },
) {
  return <h1 className="sr-only" id={id} tabIndex={-1}>{children}</h1>;
}

export function AuthLoadingRows(
  { label, rows = 2, ...props }: {
    readonly label?: string;
    readonly rows?: number;
    readonly "aria-labelledby"?: string;
    readonly "data-testid"?: string;
    readonly role?: "status";
  },
) {
  return (
    <div aria-busy="true" className="flex flex-col gap-3" {...props}>
      {label === undefined
        ? null
        : <p className="text-sm text-muted-foreground" role="status">{label}
        </p>}
      {Array.from(
        { length: rows },
        (_, index) => <Skeleton className="h-11 w-full" key={index} />,
      )}
    </div>
  );
}

type AuthMessageProps = {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
  readonly headingLevel?: 1 | 2;
  readonly "data-testid"?: string;
};

export function AuthError(props: AuthMessageProps) {
  return <AuthMessage {...props} role="alert" slot="auth-error" />;
}

export function AuthEmpty(props: Omit<AuthMessageProps, "headingLevel">) {
  return <AuthMessage {...props} slot="auth-empty" />;
}

function AuthMessage(
  { action, description, headingLevel = 2, role, slot, title, ...props }:
    & AuthMessageProps
    & {
      readonly role?: "alert";
      readonly slot: "auth-error" | "auth-empty";
    },
) {
  const Title = headingLevel === 1 ? "h1" : "h2";
  return (
    <section
      className="flex flex-col gap-4 text-center"
      data-slot={slot}
      role={role}
      {...props}
    >
      <div className="flex flex-col gap-1.5">
        <Title
          className={cn(
            "font-semibold tracking-tight text-balance outline-none",
            headingLevel === 1 ? "text-xl" : "text-base",
          )}
          tabIndex={headingLevel === 1 ? -1 : undefined}
        >
          {title}
        </Title>
        <p className="text-sm text-balance text-muted-foreground">
          {description}
        </p>
      </div>
      {action}
    </section>
  );
}

export function AuthFacts(
  { children, description, title }: {
    readonly title: string;
    readonly description: string;
    readonly children: ReactNode;
  },
) {
  return (
    <aside
      className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-4 text-left"
      data-slot="auth-facts"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </aside>
  );
}

export function AuthFact(
  { caption, icon: Icon, title }: {
    readonly icon: LucideIcon;
    readonly title: string;
    readonly caption: string;
  },
) {
  return (
    <div className="flex items-center gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
        <Icon aria-hidden="true" className="size-4" />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{caption}</span>
      </div>
    </div>
  );
}

export function AuthIdentity(
  { email, name }: { readonly name: string; readonly email: string },
) {
  return (
    <div
      className="rounded-lg border bg-muted/40 p-3 text-left"
      data-slot="auth-identity"
    >
      <AuthFact caption={email} icon={UserIcon} title={name} />
    </div>
  );
}

export type AuthCapability = {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
};

export function AuthCapabilityList(
  { items, label }: {
    readonly label: string;
    readonly items: readonly AuthCapability[];
  },
) {
  return (
    <ul aria-label={label} className="flex flex-col gap-3 text-left">
      {items.map(({ description, icon: Icon, id, title }) => (
        <li className="flex items-start gap-3" key={id}>
          <Icon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">{title}</span>
            <span className="text-sm text-muted-foreground">{description}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export const AUTH_CHOICE_SELECTOR = "[data-auth-choice]";

export function AuthChoiceList(
  { children, ...props }: {
    readonly children: ReactNode;
    readonly "data-paged-list"?: string;
    readonly "data-testid"?: string;
  },
) {
  return (
    <div
      className="flex flex-col divide-y overflow-hidden rounded-lg border"
      {...props}
    >
      {children}
    </div>
  );
}

export function AuthChoice(
  { description, initial, onSelect, title }: {
    readonly initial: string;
    readonly title: string;
    readonly description: string | null;
    readonly onSelect: () => void;
  },
) {
  return (
    <Button
      className="h-auto min-h-14 w-full justify-start gap-3 rounded-none px-3 py-2.5 text-left font-normal whitespace-normal focus-visible:ring-inset"
      data-auth-choice=""
      onClick={onSelect}
      type="button"
      variant="ghost"
    >
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-sm font-semibold"
      >
        {initial}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{title}</span>
        {description === null
          ? null
          : <span className="text-xs text-muted-foreground">{description}
          </span>}
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="text-muted-foreground rtl:rotate-180"
      />
    </Button>
  );
}

export function AuthLoadMore(
  { labels, name, onLoadMore, state }: {
    readonly name: string;
    readonly state: "ready" | "loading" | "error";
    readonly labels: {
      readonly controls: string;
      readonly loadMore: string;
      readonly loading: string;
      readonly retry: string;
    };
    readonly onLoadMore: () => void;
  },
) {
  if (state === "error") {
    return (
      <div role="alert">
        <Button
          className="h-11 w-full"
          data-paged-retry={name}
          onClick={onLoadMore}
          size="lg"
          type="button"
          variant="outline"
        >
          {labels.retry}
        </Button>
      </div>
    );
  }
  return (
    <nav aria-label={labels.controls}>
      <Button
        className="h-11 w-full"
        data-paged-more={name}
        disabled={state === "loading"}
        onClick={onLoadMore}
        size="lg"
        type="button"
        variant="outline"
      >
        {state === "loading" ? labels.loading : labels.loadMore}
      </Button>
    </nav>
  );
}
