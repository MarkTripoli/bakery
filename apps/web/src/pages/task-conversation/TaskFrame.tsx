import { type ReactNode, useEffect, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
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
  home?: ReactNode;
  trailLabel: string;
  title: ReactNode;
  status: ReactNode;
  trailing: ReactNode;
  context?: ReactNode;
  notices?: ReactNode;
  composer: ReactNode;
  children: ReactNode;
  panel: ReactNode;
  wide?: boolean;
}>;

const PANEL_SIZE = "42%";
const WIDE_PANEL_SIZE = "65%";

export function TaskFrame(
  {
    busy,
    children,
    composer,
    context,
    home,
    label,
    leading,
    notices,
    panel,
    phone,
    status,
    title,
    trailLabel,
    trailing,
    wide = false,
  }: TaskFrameProps,
) {
  const panelRef = usePanelRef();
  const hasPanel = Boolean(panel);
  const [sizedWide, setSizedWide] = useState(false);
  useEffect(() => {
    if (!hasPanel) {
      setSizedWide(false);
      return;
    }
    if (sizedWide === wide) return;
    setSizedWide(wide);
    panelRef.current?.resize(wide ? WIDE_PANEL_SIZE : PANEL_SIZE);
  }, [hasPanel, panelRef, sizedWide, wide]);
  const heading = (
    <h1
      className={cn(
        "min-w-0 text-sm leading-6 font-medium text-foreground",
        phone ? "col-start-2 row-start-1 break-words" : "truncate",
      )}
    >
      {title}
    </h1>
  );
  const conversation = (
    <article
      role="region"
      aria-label={label}
      aria-busy={busy || undefined}
      data-ui-region="task-conversation"
      data-slot="task-frame"
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background font-sans text-foreground"
    >
      <header
        className={cn(
          "min-h-13 shrink-0 border-b border-border/60 px-3 md:px-5",
          phone
            ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-1.5"
            : "flex items-center gap-2",
        )}
      >
        {leading}
        <div
          className={phone
            ? "contents"
            : "flex min-w-0 flex-1 items-center gap-2.5"}
        >
          {home
            ? (
              <Breadcrumb aria-label={trailLabel} className="min-w-0">
                <BreadcrumbList className="flex-nowrap text-sm">
                  <BreadcrumbItem className="shrink-0">
                    <BreadcrumbLink asChild>{home}</BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem aria-current="page" className="min-w-0">
                    {heading}
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            )
            : heading}
          {phone
            ? (
              <div className="col-span-2 col-start-2 row-start-2 flex min-w-0 pb-1">
                {status}
              </div>
            )
            : status}
        </div>
        <div
          className={cn(
            "flex shrink-0 items-center gap-1",
            phone && "col-start-3 row-start-1",
          )}
        >
          {trailing}
        </div>
      </header>
      <div
        className="relative min-h-0 flex-1 overflow-y-auto"
        data-slot="task-transcript"
        tabIndex={0}
      >
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-5 px-4 pt-6 pb-10 md:px-6">
          {context}
          {notices}
          {children}
        </div>
      </div>
      <div className="shrink-0 bg-background">
        <div className="mx-auto flex w-full max-w-[46rem] flex-col gap-2 px-4 pt-2 pb-4 md:px-6">
          {composer}
        </div>
      </div>
    </article>
  );
  return (
    <div
      data-slot="task-page"
      className={cn(
        "flex w-full min-w-0 [--target-min:var(--target-coarse)]",
        phone ? "h-dvh" : "h-full",
      )}
    >
      <ResizablePanelGroup orientation="horizontal">
        <ResizablePanel id="task-conversation" minSize="35">
          {conversation}
        </ResizablePanel>
        {panel
          ? (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel
                id="task-tools"
                panelRef={panelRef}
                defaultSize="42"
                minSize="25"
                maxSize="65"
              >
                {panel}
              </ResizablePanel>
            </>
          )
          : null}
      </ResizablePanelGroup>
    </div>
  );
}
