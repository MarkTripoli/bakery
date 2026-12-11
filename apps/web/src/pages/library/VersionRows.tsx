import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
import type { WorkflowVersionResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { versionState } from "./workflow-state.ts";

export function VersionStateBadge(
  { version, activeId, workflowOn }: {
    readonly version: WorkflowVersionResponse;
    readonly activeId: string | null;
    readonly workflowOn: boolean;
  },
) {
  const { translate } = useI18n();
  const state = versionState(version, activeId, workflowOn);
  if (state === "paused" || state === "inUse") {
    const name = state === "paused"
      ? translate("library.workflow.versions.paused")
      : translate("library.workflow.versions.inUse");
    return (
      <UI.Inline gap="compact">
        <UI.Badge tone={state === "inUse" ? "success" : "neutral"}>
          {name}
        </UI.Badge>
        <UI.HelpTip closeLabel={translate("core.actions.close")} label={name}>
          {state === "paused"
            ? translate("library.workflow.versions.pausedHelp")
            : translate("library.workflow.versions.inUseHelp")}
        </UI.HelpTip>
      </UI.Inline>
    );
  }
  return (
    <UI.Badge tone="neutral">
      {state === "draft"
        ? translate("library.workflow.versions.draft")
        : state === "retired"
        ? translate("library.workflow.versions.retired")
        : translate("library.workflow.versions.published")}
    </UI.Badge>
  );
}

export function VersionRow(
  {
    version,
    activeId,
    workflowOn,
    shownId,
    sheet,
    date,
    onUse,
    useDisabled = false,
    onView,
    viewHref,
    extra,
  }: {
    readonly version: WorkflowVersionResponse;
    readonly activeId: string | null;
    readonly workflowOn: boolean;
    readonly shownId: string | null;
    readonly sheet: boolean;
    readonly date: (value: string) => string;
    readonly onUse: (() => void) | null;
    readonly useDisabled?: boolean;
    readonly onView: () => void;
    readonly viewHref: string;
    readonly extra?: ReactNode;
  },
) {
  const { translate } = useI18n();
  const state = versionState(version, activeId, workflowOn);
  return (
    <div data-version-id={version.id} data-version-state={state}>
      <UI.StackedRow
        flush
        title={translate("library.workflow.versions.row", {
          version: version.revision,
        })}
        status={
          <VersionStateBadge
            version={version}
            activeId={activeId}
            workflowOn={workflowOn}
          />
        }
      >
        <UI.Stack gap="compact">
          <UI.Text variant="caption">
            {state === "draft"
              ? translate("library.workflow.versions.changed", {
                date: date(version.updatedAt),
              })
              : translate("library.workflow.versions.created", {
                date: date(version.createdAt),
              })}
          </UI.Text>
          {sheet
            ? (
              <UI.Text variant="caption">
                {translate("library.workflow.versions.fingerprint")}
                {": "}
                <UI.DataText>{version.digest.slice(0, 12)}</UI.DataText>
              </UI.Text>
            )
            : null}
          <UI.Inline gap="compact">
            {onUse === null ? null : (
              <UI.Button
                variant="secondary"
                disabled={useDisabled}
                onClick={onUse}
              >
                {translate("library.workflow.versions.use")}
              </UI.Button>
            )}
            {sheet || state !== "retired"
              ? shownId === version.id
                ? (
                  <UI.Text variant="muted">
                    {translate("library.workflow.versions.shown")}
                  </UI.Text>
                )
                : (
                  <UI.Inline gap="compact" data-view-link="">
                    <UI.Link
                      href={viewHref}
                      aria-label={translate(
                        "library.workflow.versions.viewNamed",
                        { version: version.revision },
                      )}
                      onClick={(event) => {
                        event.preventDefault();
                        onView();
                      }}
                    >
                      {translate("library.workflow.versions.view")}
                    </UI.Link>
                  </UI.Inline>
                )
              : null}
            {extra}
          </UI.Inline>
        </UI.Stack>
      </UI.StackedRow>
    </div>
  );
}

export function UseVersionConfirm(
  { version, pending, onCancel, onConfirm, children }: {
    readonly version: WorkflowVersionResponse;
    readonly pending: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
    readonly children?: ReactNode;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.AlertDialog
      open
      onOpenChange={(next) => !next && !pending && onCancel()}
      state={pending ? "confirming" : "open"}
      title={translate("library.workflow.use.title", {
        version: version.revision,
      })}
      cancelAction={
        <UI.Button variant="secondary" onClick={onCancel}>
          {translate("core.actions.cancel")}
        </UI.Button>
      }
      confirmAction={
        <UI.Button variant="primary" disabled={pending} onClick={onConfirm}>
          {translate("library.workflow.versions.useNamed", {
            version: version.revision,
          })}
        </UI.Button>
      }
    >
      <UI.Stack gap="compact">
        <UI.Text>
          {translate("library.workflow.use.body", {
            version: version.revision,
          })}
        </UI.Text>
        {children}
      </UI.Stack>
    </UI.AlertDialog>
  );
}
