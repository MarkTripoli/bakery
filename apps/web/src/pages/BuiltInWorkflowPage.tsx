import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { SkillCrumbs, SkillPanel } from "@/components/skills/skill-layout";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  workflowPresetsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError } from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { MakeCopyDialog } from "./library/MakeCopyDialog.tsx";
import { presetSource } from "./library/copy-workflow.ts";
import { treeOf } from "./library/workflow-tree.ts";
import { WorkflowDiagram } from "./library/WorkflowDiagram.tsx";
import { DiagramViewSwitch, useDiagramView } from "./library/diagram-view.tsx";
import { presetCopy } from "./task-composer-labels.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { ArtifactNotice } from "./ArtifactPublish.tsx";

// A read-only diagram reports nothing: the problems in it belong to a draft.
const EMPTY_PROBLEMS: ReadonlyMap<string, string> = new Map();

/**
 * One built-in workflow (design-ux, #66): maintained by Bakery, so it is only
 * read here; the one action is to make a copy of it, which the organization
 * can then change.
 */
export function BuiltInWorkflowPage(
  { presetId }: { readonly presetId: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const [diagramView, setDiagramView] = useDiagramView();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const presets = useQuery(workflowPresetsQueryOptions(api, scope, null));
  const refuses = useAccessRefusal();
  const [copying, setCopying] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const preset = presets.data?.items.find((row) => row.id === presetId);
  // The same tree the editor draws, so no step is dropped from this page.
  const tree = treeOf(
    preset?.definition,
  );
  const labels = preset === undefined
    ? undefined
    : presetCopy(translate, preset.id);
  const title = labels?.title ??
    translate("library.workflow.breadcrumb" as never);

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <SkillCrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: "/library", label: translate("library.title" as never) },
          { label: title },
        ]}
      />
    </ShellSlot>
  );
  const heading = <PageHeader variant="list" flush title={title} />;

  if (presets.isPending && !presets.isError) {
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="builtin-workflow-page" variant="wide">
          {heading}
          <LoadingArea page>
            <div className="flex flex-col gap-4" aria-busy="true">
              <p className="text-sm text-foreground/70" role="status">
                {translate("library.workflow.loading" as never)}
              </p>
              <Skeleton className="h-10 w-full motion-reduce:animate-none" />
              <Skeleton className="h-10 w-full motion-reduce:animate-none" />
            </div>
          </LoadingArea>
        </SettingsContent>
      </>
    );
  }
  if (preset === undefined) {
    const failed = presets.isError;
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="builtin-workflow-page" variant="wide">
          {heading}
          {!failed
            ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {translate("library.builtIn.page.notFoundTitle" as never)}
                  </EmptyTitle>
                  <EmptyDescription>
                    {translate(
                      "library.workflow.notFound.description" as never,
                    )}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    variant="outline"
                    onClick={() =>
                      void navigate(leaveDeadEnd({ to: "/library" }))}
                  >
                    {translate("library.workflow.back" as never)}
                  </Button>
                </EmptyContent>
              </Empty>
            )
            : refuses(presets.error)
            ? <NoAccess page={translate("library.title" as never)} />
            : (
              <LoadFailed
                error={presets.error}
                title={translate(
                  (asyncKindForError(presets.error) === "offline"
                    ? "library.offlineTitle"
                    : "library.error.title") as never,
                )}
                description={translate(
                  (asyncKindForError(presets.error) === "offline"
                    ? "library.offlineDescription"
                    : "library.error.description") as never,
                )}
                action={
                  <Button
                    variant="outline"
                    onClick={() => void presets.refetch()}
                  >
                    {translate("library.retry" as never)}
                  </Button>
                }
              />
            )}
        </SettingsContent>
      </>
    );
  }

  const copyButton = canManage
    ? (
      <Button
        disabled={offline}
        onClick={() => {
          opener.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
          setCopying(true);
        }}
      >
        {translate("library.workflow.makeCopy" as never)}
      </Button>
    )
    : null;

  return (
    <>
      {breadcrumbs}
      <SettingsContent data-testid="builtin-workflow-page" variant="wide">
        <PageHeader
          variant="list"
          flush
          title={title}
          subtitle={
            <div className="flex flex-col gap-2">
              {labels?.description
                ? (
                  <p className="text-sm text-foreground/70">
                    {labels.description}
                  </p>
                )
                : null}
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">
                  {translate("library.builtIn.page.badge" as never)}
                </Badge>
                <span className="text-xs text-foreground/70">
                  {translate("library.builtIn.version" as never, {
                    version: preset.revision,
                  })}
                </span>
              </div>
            </div>
          }
          actions={copyButton}
          heroActions
        />
        <div className="flex flex-col gap-6">
          <ArtifactNotice tone="information">
            {translate(
              (canManage
                ? "library.builtIn.page.notice"
                : "library.builtIn.page.memberNotice") as never,
            )}
          </ArtifactNotice>
          <SkillPanel
            data-testid="workflow-steps"
            action={
              <DiagramViewSwitch
                onChange={setDiagramView}
                view={diagramView}
              />
            }
            title={translate("library.workflow.steps.title" as never, {
              version: preset.revision,
            })}
          >
            <p className="text-sm text-foreground/70">
              {translate("library.workflow.steps.never" as never)}
            </p>
            <WorkflowDiagram
              tree={tree}
              selectedId={null}
              problems={EMPTY_PROBLEMS}
              canManage={false}
              editable={false}
              readOnlyPage
              onAdd={() => {}}
              onSelect={() => {}}
              onViewAsCode={() => {}}
              onPick={() => {}}
              onPickClose={() => {}}
              view={diagramView}
            />
          </SkillPanel>
        </div>
      </SettingsContent>
      {copying && labels !== undefined
        ? (
          <MakeCopyDialog
            source={presetSource(preset, {
              title: labels.title,
              description: labels.description ?? null,
            })}
            onClose={() => {
              setCopying(false);
              focusAfterPaint(() => opener.current);
            }}
            onMade={(workflow) =>
              void navigate({
                to: "/library/workflows/$workflowId",
                params: { workflowId: workflow.id },
              })}
          />
        )
        : null}
    </>
  );
}
