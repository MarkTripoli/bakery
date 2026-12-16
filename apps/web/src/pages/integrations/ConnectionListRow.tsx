import type { MouseEvent, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { DataText } from "@/components/page-layout";
import { ProviderMark } from "@/components/provider-mark";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type ConnectionStatusTone = "ok" | "warn" | "off";

export type ConnectionStatus = Readonly<{
  label: string;
  tone: ConnectionStatusTone;
}>;

export type ConnectionListRowProps = Readonly<{
  provider: string;
  providerName: string;
  title: ReactNode;
  purpose?: ReactNode;
  checked?: ReactNode;
  status?: ConnectionStatus;
  href?: string;
  onOpen?: () => void;
  manage?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
  testId?: string;
}>;

const STATUS_TONE: Readonly<Record<ConnectionStatusTone, string>> = {
  ok: "text-success",
  warn: "text-warning",
  off: "text-muted-foreground",
};

export function connectionTitle(text: string) {
  return (
    <DataText
      className="block truncate font-sans text-sm font-medium break-normal"
      data-testid="connection-title"
      title={text}
    >
      {text}
    </DataText>
  );
}

export function ConnectionListRow(
  {
    actions,
    below,
    checked,
    href,
    manage,
    onOpen,
    provider,
    providerName,
    purpose,
    status,
    testId,
    title,
  }: ConnectionListRowProps,
) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey ||
      event.altKey
    ) return;
    event.preventDefault();
    onOpen?.();
  };
  const content = (
    <>
      <span aria-hidden="true" className="flex-none">
        <ProviderMark name={providerName} provider={provider} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 text-sm font-medium">{title}</span>
        {purpose
          ? <span className="text-sm text-muted-foreground">{purpose}</span>
          : null}
        {checked
          ? <span className="text-xs text-muted-foreground">{checked}</span>
          : null}
      </span>
      <span className="col-start-2 flex min-w-0 flex-wrap items-center gap-3 md:flex-none md:flex-nowrap">
        {status?.label
          ? (
            <span
              className={cn("flex-none text-sm", STATUS_TONE[status.tone])}
              data-tone={status.tone}
            >
              {status.label}
            </span>
          )
          : null}
        {manage
          ? (
            <span
              className={cn(
                buttonVariants({ size: "sm", variant: "outline" }),
                "flex-none pointer-coarse:h-11",
              )}
            >
              {manage}
            </span>
          )
          : null}
        {actions
          ? <span className="flex flex-none flex-wrap gap-2">{actions}</span>
          : null}
        {href === undefined ? null : (
          <ChevronRightIcon
            aria-hidden="true"
            className="size-5 flex-none text-muted-foreground"
          />
        )}
      </span>
    </>
  );
  const row =
    "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3 md:flex";
  return (
    <div data-testid={testId} role="listitem">
      {href === undefined ? <div className={row}>{content}</div> : (
        <a
          className={cn(
            row,
            "text-foreground no-underline outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
          )}
          href={href}
          onClick={open}
        >
          {content}
        </a>
      )}
      {below}
    </div>
  );
}

export function ConnectionList(
  { children, label, testId }: {
    readonly children: ReactNode;
    readonly label: string;
    readonly testId: string;
  },
) {
  return (
    <Card className="gap-0 py-0" size="sm">
      <div
        aria-label={label}
        className="flex flex-col divide-y"
        data-testid={testId}
        role="list"
      >
        {children}
      </div>
    </Card>
  );
}
