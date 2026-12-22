import type { ReactNode } from "react";
import { StackedRow } from "@/components/ui/data-table";
import { HelpTip } from "@/components/help-tip";
import { DataText } from "@/components/skills/skill-layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { ArtifactAlertDialog } from "../ArtifactPublish.tsx";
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
      <div className="flex h-5 items-center gap-2">
        <Badge variant={state === "inUse" ? "default" : "secondary"}>
          {name}
        </Badge>
        <HelpTip label={name}>
          {state === "paused"
            ? translate("library.workflow.versions.pausedHelp")
            : translate("library.workflow.versions.inUseHelp")}
        </HelpTip>
      </div>
    );
  }
  return (
    <Badge variant="secondary">
      {state === "draft"
        ? translate("library.workflow.versions.draft")
        : state === "retired"
        ? translate("library.workflow.versions.retired")
        : translate("library.workflow.versions.published")}
    </Badge>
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
      <StackedRow
        flush
        title={translate("library.workflow.versions.row", {
          version: version.revision,
        })}
        titleLines="wrap"
        status={
          <VersionStateBadge
            version={version}
            activeId={activeId}
            workflowOn={workflowOn}
          />
        }
      >
        <div className="flex flex-col gap-2">
          <p className="text-xs text-foreground/70">
            {state === "draft"
              ? translate("library.workflow.versions.changed", {
                date: date(version.updatedAt),
              })
              : translate("library.workflow.versions.created", {
                date: date(version.createdAt),
              })}
          </p>
          {sheet
            ? (
              <p className="text-xs text-foreground/70">
                {translate("library.workflow.versions.fingerprint")}
                {": "}
                <DataText>{version.digest.slice(0, 12)}</DataText>
              </p>
            )
            : null}
          <div className="flex flex-wrap items-center gap-2">
            {onUse === null ? null : (
              <Button
                variant="outline"
                disabled={useDisabled}
                onClick={onUse}
              >
                {translate("library.workflow.versions.use")}
              </Button>
            )}
            {sheet || state !== "retired"
              ? shownId === version.id
                ? (
                  <p className="text-sm text-foreground/70">
                    {translate("library.workflow.versions.shown")}
                  </p>
                )
                : (
                  <div
                    className="flex flex-wrap items-center gap-2"
                    data-view-link=""
                  >
                    <InlineLink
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
                    </InlineLink>
                  </div>
                )
              : null}
            {extra}
          </div>
        </div>
      </StackedRow>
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
    <ArtifactAlertDialog
      open
      busy={pending}
      onOpenChange={(next) => !next && !pending && onCancel()}
      title={translate("library.workflow.use.title", {
        version: version.revision,
      })}
      cancelAction={
        <Button variant="outline" onClick={onCancel}>
          {translate("core.actions.cancel")}
        </Button>
      }
      confirmAction={
        <Button disabled={pending} onClick={onConfirm}>
          {translate("library.workflow.versions.useNamed", {
            version: version.revision,
          })}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <p className="text-sm">
          {translate("library.workflow.use.body", {
            version: version.revision,
          })}
        </p>
        {children}
      </div>
    </ArtifactAlertDialog>
  );
}
