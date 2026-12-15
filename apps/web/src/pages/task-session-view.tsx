import type { ReactNode } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { ShellFlushMain, ShellSlot } from "../shell/shell-slots.tsx";

export type TaskSessionMessage = {
  id: string;
  author: string;
  body: string;
  time?: string;
  variant?: "person" | "agent" | "system";
};

export type TaskSessionState =
  | "loading"
  | "ready"
  | "reconnecting"
  | "error"
  | "forbidden";

export type TaskSessionViewProps = {
  breadcrumbs?: readonly { label: string; href?: string }[];
  actions?: ReactNode;
  composer?: ReactNode;
  runHeading?: {
    readonly description: string;
    readonly reference?: string;
    readonly status: string;
  };
  meta?: ReactNode;
  messages: readonly TaskSessionMessage[];
  thread?: ReactNode;
  children?: ReactNode;
  pane?: {
    action?: ReactNode;
    body: ReactNode;
    footer?: ReactNode;
    summary?: { title: ReactNode; meta?: ReactNode };
    icon: ReactNode;
    title: string;
  };
  aside?: ReactNode;
  asidePlacement?: "rail" | "inline";
  presence?: ReactNode;
  layout?: "rail" | "sheet";
  state: TaskSessionState;
  title: string;
};

function SessionPane(
  { pane }: { pane: NonNullable<TaskSessionViewProps["pane"]> },
) {
  return (
    <aside
      aria-label={pane.title}
      data-slot="session-pane"
      className="flex min-w-0 flex-col"
    >
      <div className="flex h-16 items-center gap-3 border-b px-6 text-sm">
        {pane.icon}
        <span className="flex-1">{pane.title}</span>
        {pane.action}
      </div>
      <div className="flex flex-1 flex-col gap-4 p-6">
        {pane.summary
          ? (
            <div className="flex flex-col gap-1">
              <h2 className="text-xl font-semibold">{pane.summary.title}</h2>
              {pane.summary.meta
                ? (
                  <p className="text-sm text-muted-foreground">
                    {pane.summary.meta}
                  </p>
                )
                : null}
            </div>
          )
          : null}
        {pane.body}
      </div>
      {pane.footer
        ? (
          <div className="flex flex-wrap gap-2 border-t px-6 py-4">
            {pane.footer}
          </div>
        )
        : null}
    </aside>
  );
}

function SessionMessage({ message }: { message: TaskSessionMessage }) {
  return (
    <article
      data-slot="session-message"
      data-variant={message.variant ?? "person"}
      className="flex flex-col gap-2"
    >
      <header className="flex items-baseline gap-3">
        <strong className="text-sm font-semibold">{message.author}</strong>
        {message.time
          ? (
            <time className="text-xs text-muted-foreground">
              {message.time}
            </time>
          )
          : null}
      </header>
      <p className="m-0 max-w-2xl text-sm leading-6 whitespace-pre-wrap">
        {message.body}
      </p>
    </article>
  );
}

function SessionBreadcrumbs(
  { items }: { items: readonly { label: string; href?: string }[] },
) {
  return (
    <Breadcrumb>
      <BreadcrumbList>
        {items.map((item, index) => (
          <BreadcrumbItem key={`${index}-${item.label}`}>
            {index > 0 ? <BreadcrumbSeparator /> : null}
            {item.href && index < items.length - 1
              ? <BreadcrumbLink href={item.href}>{item.label}</BreadcrumbLink>
              : <BreadcrumbPage>{item.label}</BreadcrumbPage>}
          </BreadcrumbItem>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function TaskSessionView(
  {
    actions,
    aside,
    asidePlacement = "rail",
    breadcrumbs,
    children,
    composer,
    layout = "rail",
    messages,
    runHeading,
    meta,
    pane,
    presence,
    state,
    thread,
    title,
  }: TaskSessionViewProps,
) {
  const sheet = layout === "sheet";
  const inlineAside = sheet || asidePlacement === "inline";
  const paneElement = aside ?? (pane && <SessionPane pane={pane} />);
  const transcript = thread ?? (
    <>
      {messages.map((message) => (
        <SessionMessage key={message.id} message={message} />
      ))}
      {children}
    </>
  );
  const settled = state === "error" || state === "forbidden";
  return (
    <>
      <ShellFlushMain />
      {breadcrumbs && (
        <ShellSlot name="breadcrumbs">
          <SessionBreadcrumbs items={breadcrumbs} />
        </ShellSlot>
      )}
      {actions && <ShellSlot name="actions">{actions}</ShellSlot>}
      {paneElement && !inlineAside && (
        <ShellSlot name="inspector" size="wide">{paneElement}</ShellSlot>
      )}
      <article
        aria-busy={state === "loading" || state === "reconnecting" ||
          undefined}
        aria-live={settled ? "polite" : undefined}
        aria-atomic={settled ? "true" : undefined}
        data-slot="task-session"
        data-state={state}
        data-variant={sheet ? "sheet" : "rail"}
        className="flex min-w-0 flex-col text-foreground"
      >
        <header className="flex flex-col gap-2 p-5 sm:p-6">
          {runHeading
            ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-3">
                  {runHeading.reference
                    ? (
                      <span className="text-xs font-semibold text-muted-foreground">
                        {runHeading.reference}
                      </span>
                    )
                    : null}
                  <span className="rounded-sm bg-muted px-2 py-1 text-xs font-medium">
                    {runHeading.status}
                  </span>
                </div>
                <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
                  {title}
                </h1>
                <p className="m-0 text-sm text-muted-foreground">
                  {runHeading.description}
                </p>
              </div>
            )
            : (
              <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
                {title}
              </h1>
            )}
          {meta || presence
            ? (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <div className="min-w-0 flex-1 wrap-anywhere">{meta}</div>
                {presence ? <div>{presence}</div> : null}
              </div>
            )
            : null}
        </header>
        <div className="flex flex-1 flex-col gap-6 px-5 pt-7 pb-1 sm:px-8">
          {transcript}
          {inlineAside && paneElement
            ? <div className="border-t pt-4">{paneElement}</div>
            : null}
        </div>
        {composer
          ? <div className="px-5 pt-2 pb-5 sm:px-8">{composer}</div>
          : null}
      </article>
    </>
  );
}
