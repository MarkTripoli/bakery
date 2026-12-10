import { type ReactNode, useMemo } from "react";
import * as UI from "@bakery/ui";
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
  const shown = settled.slice(0, DOTS_SHOWN).reverse();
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
    busy,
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
    readonly busy: boolean;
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
  const now = useMemo(() => new Date(), [versions]);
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
      when: changedWhen(live.createdAt, now, locale, timeZone),
    });
  const tone = live === undefined || unlisted || !workflowOn
    ? "neutral"
    : "success";
  const statusLines = (
    <span data-ui-region="workflow-dock-status">
      <UI.StatusDot size="strong" tone={tone}>{headline}</UI.StatusDot>
      {byline === null ? null : (
        <UI.Text variant="caption">
          {live === undefined
            ? byline
            : <span title={full(live.createdAt)}>{byline}</span>}
        </UI.Text>
      )}
    </span>
  );

  if (failed) {
    return (
      <section
        aria-label={translate("library.editor.dock.label")}
        data-state="error"
        data-testid="editor-dock"
        data-ui-region="workflow-dock"
      >
        <UI.Text role="alert">
          {translate("library.editor.dock.failed")}
        </UI.Text>
        <UI.Button variant="quiet" onClick={onRetry}>
          {translate("library.editor.dock.retry")}
        </UI.Button>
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
        data-layout="phone"
        data-state="ready"
        data-testid="editor-dock"
        data-ui-region="workflow-dock"
      >
        <UI.Button
          aria-haspopup="dialog"
          data-testid="editor-dock-card"
          onClick={() => onOpenChange(true)}
          variant="secondary"
        >
          {statusLines}
          <span aria-hidden="true" data-ui-region="workflow-dock-dots">
            {[...newest, ...(draft === undefined ? [] : [draft])].map((dot) => (
              <span
                data-dock-mark=""
                data-kind={dot.kind}
                key={dot.version.id}
              />
            ))}
          </span>
          <UI.IconGlyph name="chevron-up" />
        </UI.Button>
        <UI.Sheet
          aria-label={translate("library.editor.dock.label")}
          data-testid="editor-versions-sheet"
          onOpenChange={onOpenChange}
          open={open}
          title={translate("library.workflow.versions.title")}
          variant="bottom"
        >
          {list}
          {footer}
          {onHistory === null ? null : (
            <UI.Button
              data-testid="editor-dock-history"
              onClick={onHistory}
              variant="secondary"
            >
              {translate("library.workflow.editor.history.open")}
            </UI.Button>
          )}
        </UI.Sheet>
      </section>
    );
  }

  return (
    <section
      aria-label={translate("library.editor.dock.label")}
      data-state="ready"
      data-testid="editor-dock"
      data-ui-region="workflow-dock"
    >
      {statusLines}
      <UI.Inline
        gap="compact"
        aria-label={translate("library.editor.dock.dots")}
        data-ui-region="workflow-dock-dots"
        role="list"
      >
        {older === 0 ? null : (
          <UI.Button
            aria-label={translate("library.editor.dock.olderLabel", {
              count: older,
            })}
            data-dock-older=""
            onClick={() => onOpenChange(true)}
            variant="quiet"
          >
            {translate("library.editor.dock.older", { count: older })}
          </UI.Button>
        )}
        {dots.map((dot) => (
          <span key={dot.version.id} role="listitem">
            <UI.Tooltip
              content={busy
                ? translate("library.editor.dock.saving")
                : dotTip(dot)}
            >
              <UI.Button
                aria-current={dot.version.id === canvasId ? "true" : undefined}
                aria-label={dotTip(dot)}
                data-dock-dot=""
                data-kind={dot.kind}
                data-version-state={versionState(
                  dot.version,
                  activeId,
                  workflowOn,
                )}
                disabled={busy}
                onClick={() => onView(dot.version)}
                variant="quiet"
              >
                <span
                  aria-hidden="true"
                  data-dock-mark=""
                  data-kind={dot.kind}
                />
                {dot.kind === "draft" ? <span>{dotName(dot)}</span> : null}
              </UI.Button>
            </UI.Tooltip>
          </span>
        ))}
      </UI.Inline>
      <UI.Inline gap="compact" data-ui-region="workflow-dock-actions">
        <UI.Popover
          align="end"
          floating
          label={translate("library.workflow.versions.title")}
          onOpenChange={onOpenChange}
          open={open}
          trigger={translate("library.workflow.versions.title")}
          triggerAppearance="toolbar"
          triggerNamedByContent
          variant="interactive"
        >
          <UI.Stack
            data-testid="editor-versions-list"
            data-ui-region="workflow-versions-list"
            gap="compact"
          >
            {list}
            {footer}
          </UI.Stack>
        </UI.Popover>
        {onHistory === null ? null : (
          <UI.Button
            data-testid="editor-dock-history"
            onClick={onHistory}
            variant="quiet"
          >
            {translate("library.workflow.editor.history.open")}
          </UI.Button>
        )}
      </UI.Inline>
    </section>
  );
}
