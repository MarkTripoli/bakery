import {
  type AnchorHTMLAttributes,
  type ReactNode,
  type Ref,
  useId,
} from "react";
import { ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";

export function PageWithRail(
  { children, rail }: {
    readonly children: ReactNode;
    readonly rail: ReactNode;
  },
) {
  return (
    <div
      data-slot="page-with-rail"
      className="grid min-w-0 gap-6 min-[1280px]:grid-cols-[minmax(0,56rem)_18rem] min-[1280px]:items-start"
    >
      <div className="min-w-0">{children}</div>
      <aside
        data-slot="page-rail"
        className="grid min-w-0 content-start gap-4 max-[1279px]:max-w-4xl md:max-[1279px]:grid-cols-2"
      >
        {rail}
      </aside>
    </div>
  );
}

export function RailPanel(
  { action, children, defaultOpen, phone, title }: {
    readonly title: string;
    readonly defaultOpen?: boolean;
    readonly action?: ReactNode;
    readonly phone: boolean;
    readonly children: ReactNode;
  },
) {
  const headingId = useId();
  if (phone) {
    return (
      <Collapsible asChild defaultOpen={defaultOpen}>
        <Card
          aria-labelledby={headingId}
          data-slot="rail-panel"
          className="group/rail gap-0 px-4 py-1"
          role="region"
        >
          <h2 id={headingId} className="text-sm font-medium">
            <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-data-[state=open]/rail:rotate-90 rtl:group-data-[state=closed]/rail:-scale-x-100"
              />
              {title}
            </CollapsibleTrigger>
          </h2>
          <CollapsibleContent className="pb-3">
            {children}
            {action ? <div className="pt-2 text-sm">{action}</div> : null}
          </CollapsibleContent>
        </Card>
      </Collapsible>
    );
  }
  return (
    <Card
      aria-labelledby={headingId}
      data-slot="rail-panel"
      className="gap-3 px-4 py-4"
      role="region"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-sm font-medium">{title}</h2>
        {action ? <div className="text-sm">{action}</div> : null}
      </div>
      {children}
    </Card>
  );
}

export function RailAnchor(
  { ref, ...anchor }:
    & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "style">
    & { readonly ref?: Ref<HTMLAnchorElement> },
) {
  return (
    <a
      ref={ref}
      className="rounded-sm text-foreground no-underline outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      {...anchor}
    />
  );
}

export function RailList({ children }: { readonly children: ReactNode }) {
  return <ul className="m-0 flex list-none flex-col gap-1 p-0">{children}</ul>;
}

export function RailRow(
  { description, icon, label, meta, trailing }: {
    readonly icon?: ReactNode;
    readonly label: ReactNode;
    readonly description?: string;
    readonly meta?: ReactNode;
    readonly trailing?: ReactNode;
  },
) {
  return (
    <li className="flex min-h-9 items-center gap-2.5 text-sm">
      {icon
        ? <span className="flex shrink-0 [&_svg]:size-4">{icon}</span>
        : null}
      <span className="min-w-0 flex-1 wrap-anywhere">
        {description === undefined ? label : (
          <>
            <span className="block font-medium">{label}</span>
            <span className="block text-xs text-muted-foreground">
              {description}
            </span>
          </>
        )}
      </span>
      {meta
        ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {meta}
          </span>
        )
        : null}
      {trailing
        ? (
          <span className="flex shrink-0 pointer-coarse:[&_button]:h-11">
            {trailing}
          </span>
        )
        : null}
    </li>
  );
}

export function RailNote({ children }: { readonly children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

export function RailError(
  { message, onRetry, retry, retryLabel }: {
    readonly message: string;
    readonly retry: string;
    readonly retryLabel: string;
    readonly onRetry: () => void;
  },
) {
  return (
    <div className="flex flex-col items-start gap-2">
      <RailNote>{message}</RailNote>
      <Button
        size="sm"
        variant="outline"
        aria-label={retryLabel}
        onClick={onRetry}
      >
        {retry}
      </Button>
    </div>
  );
}

export function RailLoading({ label }: { readonly label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="flex flex-col gap-2">
      <Skeleton className="h-6 w-full" />
      <Skeleton className="h-6 w-full" />
      <Skeleton className="h-6 w-4/5" />
    </div>
  );
}

export function RailStat(
  { icon, label, value }: {
    readonly icon: ReactNode;
    readonly label: string;
    readonly value: string;
  },
) {
  return (
    <li className="flex min-h-11 items-center gap-3 text-sm">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full border text-muted-foreground [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">{label}</span>
      <span className="shrink-0 text-lg tabular-nums">{value}</span>
    </li>
  );
}
