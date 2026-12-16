import { type ReactNode, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

const RUN_CARD = "gap-4 px-4 py-4 text-sm";
const RUN_ACTIONS = "flex flex-wrap items-center gap-3";

export type RunIdentityProps = {
  title: string;
  notice?: { title: string; description: string; action?: ReactNode };
  worker: string | null;
  attempt: string | null;
  lease: string | null;
  leaseTone?: "warning";
  detail: ReactNode;
  unknownLabel: string;
};

export function RunIdentity(
  { title, notice, worker, attempt, lease, leaseTone, detail, unknownLabel }:
    RunIdentityProps,
) {
  return (
    <>
      {notice && (
        <Card role="status" className={RUN_CARD}>
          <h2 className="text-base font-medium">{notice.title}</h2>
          <p className="m-0 text-muted-foreground">{notice.description}</p>
          {notice.action && <div className={RUN_ACTIONS}>{notice.action}</div>}
        </Card>
      )}
      <Card
        role="region"
        aria-label={title}
        className={RUN_CARD}
        data-ui-component="runIdentity"
        data-variant="default"
        data-state={worker && attempt && lease ? "known" : "unknown"}
      >
        <h2 className="text-base font-medium">{title}</h2>
        {attempt
          ? (
            <div className={RUN_ACTIONS}>
              <Badge variant="secondary">{attempt}</Badge>
              <Badge
                variant="secondary"
                data-tone={leaseTone}
                className="data-[tone=warning]:bg-amber-500/10 data-[tone=warning]:text-amber-950 dark:data-[tone=warning]:text-amber-100"
              >
                {lease ?? unknownLabel}
              </Badge>
            </div>
          )
          : null}
        <p className="m-0 text-xs text-muted-foreground">{detail}</p>
      </Card>
    </>
  );
}

export type RunLogEntry = {
  id: string;
  message: ReactNode;
  source?: ReactNode;
  timestamp?: string;
};

export type RunOutputState =
  | "loading"
  | "live"
  | "reconnecting"
  | "paused"
  | "error"
  | "complete"
  | "reset"
  | "truncated"
  | "interrupted";

export type RunOutputPanelProps = {
  title: string;
  entries: RunLogEntry[];
  state: RunOutputState;
  statusLabel: string;
  captureLabel: string;
  savedLabel?: string;
  notice?: string;
  archiveLinks?: { id: string; href: string; label: string }[];
  archiveActions?: ReactNode;
  downloadLink?: {
    href: string;
    label: string;
    accessibleLabel?: string;
    filename?: string;
  };
  latestLabel: string;
  announce?: boolean;
};

export function RunOutputPanel(
  {
    title,
    entries,
    state,
    statusLabel,
    captureLabel,
    savedLabel,
    notice,
    archiveLinks,
    archiveActions,
    downloadLink,
    latestLabel,
    announce = true,
  }: RunOutputPanelProps,
) {
  const outputRef = useRef<HTMLDivElement>(null);
  const streaming = state === "live" && announce;
  return (
    <Card
      role="region"
      aria-label={title}
      className={RUN_CARD}
      data-ui-component="runOutputPanel"
      data-variant="default"
      data-state={state}
    >
      <h2 className="text-base font-medium">{title}</h2>
      <div
        className={RUN_ACTIONS}
        role={announce ? "status" : undefined}
      >
        <Badge variant="secondary">{statusLabel}</Badge>
        <span className="text-xs text-muted-foreground">{captureLabel}</span>
        {savedLabel
          ? <span className="text-xs text-muted-foreground">{savedLabel}</span>
          : null}
      </div>
      {notice
        ? (
          <p
            className="m-0 rounded-md bg-muted p-4"
            role={announce ? "status" : undefined}
          >
            {notice}
          </p>
        )
        : null}
      <div ref={outputRef}>
        <section
          aria-label={`${title} ${captureLabel}`}
          aria-live={streaming ? "polite" : undefined}
          data-state="ready"
          data-variant={streaming ? "streaming" : "static"}
          data-presentation="output"
          data-ui-component="logViewer"
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-md bg-muted p-4 font-mono text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap gap-x-2">
                {entry.timestamp
                  ? <time dateTime={entry.timestamp}>{entry.timestamp}</time>
                  : null}
                {entry.source
                  ? (
                    <span className="text-muted-foreground">
                      {entry.source}
                    </span>
                  )
                  : null}
                <code className="font-mono break-words whitespace-pre-wrap">
                  {entry.message}
                </code>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <div className={RUN_ACTIONS}>
        {downloadLink
          ? (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="pointer-coarse:h-11"
            >
              <a
                href={downloadLink.href}
                download={downloadLink.filename}
                aria-label={downloadLink.accessibleLabel}
              >
                {downloadLink.label}
              </a>
            </Button>
          )
          : null}
        {archiveLinks?.map((link) => (
          <Button
            asChild
            key={link.id}
            variant="outline"
            size="sm"
            className="pointer-coarse:h-11"
          >
            <a href={link.href}>{link.label}</a>
          </Button>
        ))}
        {archiveActions}
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          onClick={() => {
            const viewer = outputRef.current?.querySelector("section");
            viewer?.scrollTo({ top: viewer.scrollHeight });
            viewer?.focus({ preventScroll: true });
          }}
        >
          {latestLabel}
        </Button>
      </div>
    </Card>
  );
}

export function TaskRunStreamView(
  { identity, output, selection, pagination }: {
    readonly identity: RunIdentityProps;
    readonly output: RunOutputPanelProps;
    readonly selection?: ReactNode;
    readonly pagination?: ReactNode;
  },
) {
  return (
    <Card
      data-slot="run-stream-stack"
      className="gap-4 overflow-visible rounded-none bg-transparent py-0 shadow-none ring-0"
    >
      {selection}
      <RunIdentity {...identity} />
      <RunOutputPanel {...output} />
      {pagination}
    </Card>
  );
}
