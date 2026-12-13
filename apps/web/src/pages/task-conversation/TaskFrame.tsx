import type { ReactNode } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { cn } from "@/lib/utils";

export type TaskFrameState =
  | "loading"
  | "ready"
  | "reconnecting"
  | "error"
  | "forbidden";

export type TaskFrameProps = Readonly<{
  label: string;
  phone: boolean;
  busy: boolean;
  leading?: ReactNode;
  title: ReactNode;
  status: ReactNode;
  trailing: ReactNode;
  context?: ReactNode;
  notices?: ReactNode;
  composer: ReactNode;
  children: ReactNode;
  panel: ReactNode;
}>;

export function TaskFrame(
  {
    busy,
    children,
    composer,
    context,
    label,
    leading,
    notices,
    panel,
    phone,
    status,
    title,
    trailing,
  }: TaskFrameProps,
) {
  const conversation = (
    <article
      role="region"
      aria-label={label}
      aria-busy={busy || undefined}
      data-ui-region="task-conversation"
      data-slot="task-frame"
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background font-sans text-foreground"
    >
      <header className="flex min-h-14 shrink-0 items-center gap-2 border-b px-3 md:px-6">
        {leading}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <h1 className="min-w-0 truncate text-[15px] leading-6 font-semibold tracking-tight">
            {title}
          </h1>
          {status}
        </div>
        <div className="flex shrink-0 items-center gap-1">{trailing}</div>
      </header>
      <div
        className="relative min-h-0 flex-1 overflow-y-auto"
        data-slot="task-transcript"
        tabIndex={0}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-5 pb-10 md:px-8">
          {context}
          {notices}
          {children}
        </div>
      </div>
      <div className="shrink-0 bg-background">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pt-2 pb-4 md:px-8">
          {composer}
        </div>
      </div>
    </article>
  );
  return (
    <div
      data-slot="task-page"
      className={cn(
        "flex w-full min-w-0",
        phone ? "h-dvh" : "h-[calc(100dvh_-_var(--layout-header))]",
      )}
    >
      {panel
        ? (
          <ResizablePanelGroup orientation="horizontal">
            <ResizablePanel id="task-conversation" minSize="35">
              {conversation}
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel
              id="task-tools"
              defaultSize="42"
              minSize="25"
              maxSize="65"
            >
              {panel}
            </ResizablePanel>
          </ResizablePanelGroup>
        )
        : conversation}
    </div>
  );
}
