import { type ReactNode, useMemo } from "react";
import { ChevronUpIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { EditorSheet } from "./EditorPanel.tsx";
import type { WorkflowVersionResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { changedWhen } from "./skills-state.ts";
import { newestFirst, versionState } from "./workflow-state.ts";

const DOTS_SHOWN = 8;
const PHONE_DOTS = 2;

type Dot = {
  readonly version: WorkflowVersionResponse;
  readonly kind: "live" | "published" | "retired" | "draft";
};

function dotsOf(
  versions: readonly WorkflowVersionResponse[],
  activeId: string | null,
): { readonly dots: readonly Dot[]; readonly older: number } {
  const settled = newestFirst(versions).filter((version) =>
    version.status !== "draft"
  );
  const newest = settled.slice(0, DOTS_SHOWN).reverse();
  const onlyLive = newest.length === 1 && newest[0]?.id === activeId;
  const shown = onlyLive ? [] : newest;
  const draft = versions.find((version) => version.status === "draft");
  return {
    dots: [
      ...shown.map((version): Dot => ({
        version,
        kind: version.id === activeId
          ? "live"
          : version.status === "retired"
          ? "retired"
          : "published",
      })),
      ...(draft === undefined
        ? []
        : [{ version: draft, kind: "draft" as const }]),
    ],
    older: Math.max(0, settled.length - DOTS_SHOWN),
  };
}

export function WorkflowDock(
  {
    failed,
    versions,
    activeId,
    workflowOn,
    unlisted,
    canvasId,
    phone,
    nameOf,
    open,
    onOpenChange,
    list,
    footer,
    onView,
    onHistory,
    onRetry,
  }: {
    readonly failed: boolean;
    readonly versions: readonly WorkflowVersionResponse[];
    readonly activeId: string | null;
    readonly workflowOn: boolean;
    readonly unlisted: boolean;
    readonly canvasId: string | null;
    readonly phone: boolean;
    readonly nameOf: (principalId: string) => string;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly list: ReactNode;
    readonly footer: ReactNode;
    readonly onView: (version: WorkflowVersionResponse) => void;
    readonly onHistory: (() => void) | null;
    readonly onRetry: () => void;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  const full = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  const live = versions.find((version) => version.id === activeId);
  const { dots, older } = useMemo(
    () => dotsOf(versions, activeId),
    [versions, activeId],
  );
  const stateWord = (dot: Dot) =>
    dot.kind === "live"
      ? translate("library.workflow.versions.inUse")
      : dot.kind === "retired"
      ? translate("library.workflow.versions.retired")
      : dot.kind === "draft"
      ? translate("library.workflow.versions.draft")
      : translate("library.workflow.versions.published");
  const dotName = (dot: Dot) =>
    dot.kind === "draft"
      ? translate("library.editor.dock.draft", {
        version: dot.version.revision,
      })
      : String(dot.version.revision);
  const dotTip = (dot: Dot) =>
    translate("library.editor.dock.dot", {
      version: dot.version.revision,
      state: stateWord(dot),
      date: day(
        dot.kind === "draft" ? dot.version.updatedAt : dot.version.createdAt,
      ),
    });

  const headline = live === undefined
    ? versions.length === 0
      ? translate("library.workflow.versions.none")
      : translate("library.editor.dock.notLive")
    : unlisted
    ? translate("library.editor.dock.newest", { version: live.revision })
    : translate("library.editor.dock.live", { version: live.revision });
  const byline = live === undefined
    ? versions.length === 0
      ? null
      : translate("library.editor.dock.notLiveHelp")
    : translate("library.editor.dock.by", {
      name: nameOf(live.createdBy),
      when: changedWhen(live.createdAt, new Date(), locale, timeZone),
    });
  const tone = live === undefined || unlisted || !workflowOn
    ? "neutral"
    : "success";
  const statusLines = (
    <span
      className="flex min-w-0 flex-col text-start"
      data-ui-region="workflow-dock-status"
    >
      <span className="inline-flex items-center gap-2 text-sm font-medium">
        <span
          aria-hidden="true"
          className={cn(
            "size-2 shrink-0 rounded-full",
            tone === "success" ? "bg-emerald-500" : "bg-muted-foreground",
          )}
        />
        <span>{headline}</span>
      </span>
      {byline === null ? null : (
        <span className="text-xs text-muted-foreground">
          {live === undefined
            ? byline
            : <span title={full(live.createdAt)}>{byline}</span>}
        </span>
      )}
    </span>
  );

  if (failed) {
    return (
      <section
        aria-label={translate("library.editor.dock.label")}
        className="box-border flex min-h-[calc(var(--target-coarse)+var(--space-3))] w-full flex-wrap items-center justify-between gap-4 bg-background sticky bottom-0 border-t border-border px-4 py-2"
        data-state="error"
        data-testid="editor-dock"
        data-ui-region="workflow-dock"
      >
        <p className="text-sm" role="alert">
          {translate("library.editor.dock.failed")}
        </p>
        <Button
          className="pointer-coarse:h-11"
          onClick={onRetry}
          variant="ghost"
        >
          {translate("library.editor.dock.retry")}
        </Button>
      </section>
    );
  }

  if (phone) {
    const newest = dots.filter((dot) => dot.kind !== "draft").slice(
      -PHONE_DOTS,
    );
    const draft = dots.find((dot) => dot.kind === "draft");
    return (
      <section
        aria-label={translate("library.editor.dock.label")}
        className="box-border flex min-h-[calc(var(--target-coarse)+var(--space-3))] w-full flex-wrap items-center justify-between gap-4 bg-background sticky! bottom-[calc(var(--shell-bottom-inset,0px)+0.5rem)]! z-10 rounded-md border border-border p-0"
        data-layout="phone"
        data-state="ready"
        data-testid="editor-dock"
        data-ui-region="workflow-dock"
      >
        <Button
          aria-haspopup="dialog"
          className="h-auto min-h-11 w-full justify-between whitespace-normal py-2"
          data-testid="editor-dock-card"
          onClick={() => onOpenChange(true)}
          variant="secondary"
        >
          {statusLines}
          <span
            aria-hidden="true"
            className="flex min-w-0 flex-none items-center justify-center gap-1"
            data-ui-region="workflow-dock-dots"
          >
            {[...newest, ...(draft === undefined ? [] : [draft])].map((dot) => (
              <span
                data-dock-mark=""
                data-kind={dot.kind}
                key={dot.version.id}
              />
            ))}
          </span>
          <ChevronUpIcon aria-hidden="true" />
        </Button>
        <EditorSheet
          label={translate("library.editor.dock.label")}
          onOpenChange={onOpenChange}
          open={open}
          side="bottom"
          testId="editor-versions-sheet"
          title={translate("library.workflow.versions.title")}
        >
          {list}
          {footer}
          {onHistory === null ? null : (
            <Button
              className="pointer-coarse:h-11"
              data-testid="editor-dock-history"
              onClick={onHistory}
              variant="secondary"
            >
              {translate("library.workflow.editor.history.open")}
            </Button>
          )}
        </EditorSheet>
      </section>
    );
  }

  return (
    <TooltipProvider>
      <section
        aria-label={translate("library.editor.dock.label")}
        className="box-border flex min-h-[calc(var(--target-coarse)+var(--space-3))] w-full flex-wrap items-center justify-between gap-4 bg-background sticky bottom-0 border-t border-border px-4 py-2"
        data-state="ready"
        data-testid="editor-dock"
        data-ui-region="workflow-dock"
      >
        {statusLines}
        <div
          aria-label={translate("library.editor.dock.dots")}
          className="flex min-w-0 flex-auto flex-wrap items-center justify-center gap-1"
          data-ui-region="workflow-dock-dots"
          role="list"
        >
          {older === 0 ? null : (
            <Button
              aria-label={translate("library.editor.dock.olderLabel", {
                count: older,
              })}
              className="pointer-coarse:h-11"
              data-dock-older=""
              onClick={() => onOpenChange(true)}
              variant="ghost"
            >
              {translate("library.editor.dock.older", { count: older })}
            </Button>
          )}
          {dots.map((dot) => (
            <span className="flex" key={dot.version.id} role="listitem">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-current={dot.version.id === canvasId
                      ? "true"
                      : undefined}
                    aria-label={dotTip(dot)}
                    data-dock-dot=""
                    data-kind={dot.kind}
                    data-version-state={versionState(
                      dot.version,
                      activeId,
                      workflowOn,
                    )}
                    onClick={() =>
                      onView(dot.version)}
                    variant="ghost"
                  >
                    <span
                      aria-hidden="true"
                      data-dock-mark=""
                      data-kind={dot.kind}
                    />
                    {dot.kind === "draft" ? <span>{dotName(dot)}</span> : null}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{dotTip(dot)}</TooltipContent>
              </Tooltip>
            </span>
          ))}
        </div>
        <div
          className="flex flex-none flex-wrap items-center gap-2"
          data-ui-region="workflow-dock-actions"
        >
          <Popover onOpenChange={onOpenChange} open={open}>
            <PopoverTrigger asChild>
              <Button className="pointer-coarse:h-11" variant="outline">
                {translate("library.workflow.versions.title")}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              aria-label={translate("library.workflow.versions.title")}
              className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col"
            >
              <div
                className="flex min-h-0 flex-col gap-2 overflow-y-auto"
                data-testid="editor-versions-list"
                data-ui-region="workflow-versions-list"
              >
                {list}
                {footer}
              </div>
            </PopoverContent>
          </Popover>
          {onHistory === null ? null : (
            <Button
              className="pointer-coarse:h-11"
              data-testid="editor-dock-history"
              onClick={onHistory}
              variant="ghost"
            >
              {translate("library.workflow.editor.history.open")}
            </Button>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}
