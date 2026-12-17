import type { ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { XIcon } from "lucide-react";
import { AppToast } from "@/components/app-toast";
import { FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { SkillCrumbs, SkillPanel } from "@/components/skills/skill-layout";
import type {
  AgentVersionResponse,
  WorkflowDefinitionResponse,
  WorkflowVersionResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  agentVersionsQueryOptions,
  effectiveAccessQueryOptions,
  libraryAgentsQueryOptions,
  workflowQueryOptions,
  workflowVersionSkillsQueryOptions,
  workflowVersionsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { UseVersionConfirm, VersionRow } from "./library/VersionRows.tsx";
import { LibraryListingNotice } from "./library/LibraryListingNotice.tsx";
import { MakeCopyDialog } from "./library/MakeCopyDialog.tsx";
import { SaveToLibraryDialog } from "./library/SaveToLibraryDialog.tsx";
import { useLibraryListing } from "./library/use-library-listing.ts";
import { versionSource } from "./library/copy-workflow.ts";
import {
  agentBindings,
  canUse,
  defaultVersion,
  exportFileName,
  newestFirst,
  stepName,
} from "./library/workflow-state.ts";
import { stepsOfTree, treeOf } from "./library/workflow-tree.ts";
import { memorySeatsOf } from "./library/memory-seats.ts";
import { SeatMemorySection } from "./library/SeatMemorySection.tsx";
import { WorkflowDiagram } from "./library/WorkflowDiagram.tsx";
import { DraftKeptNotice } from "./library/DraftKeptNotice.tsx";
import { leftoverDraftOf, rewriteDraft } from "./library/leftover-draft.ts";
import { startCardOf } from "./library/start-card.ts";
import { startsOfVersion } from "./library/start-list.ts";
import { DiagramViewSwitch, useDiagramView } from "./library/diagram-view.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";

/** How many versions the Versions card lists before "Show all". */
const CARD_VERSIONS = 5;
type Replaced = Readonly<{
  used: WorkflowVersionResponse;
  wasInUse: WorkflowVersionResponse;
}>;
// A read-only diagram reports nothing: the problems in it belong to a draft.
const EMPTY_PROBLEMS: ReadonlyMap<string, string> = new Map();

type Dialog =
  | { readonly kind: "use"; readonly version: WorkflowVersionResponse }
  | { readonly kind: "off" }
  | { readonly kind: "rename" }
  | { readonly kind: "copy" }
  | { readonly kind: "library"; readonly versionId: string }
  | { readonly kind: "all" }
  | null;

/** What went wrong with a change, in the words the page has for it. */
type Failure = "conflict" | "offline" | "failed" | null;

function failureOf(error: unknown): Exclude<Failure, null> {
  if (asyncKindForError(error) === "offline") return "offline";
  const status = failureStatus(error);
  return status === 409 || status === 412 ? "conflict" : "failed";
}

/**
 * One workflow of the organization (design-ux, #66): its steps in the version
 * being viewed, its versions with the one in use, and the changes an
 * administrator may make to which version is used and whether it is on.
 * Editing a version is the editor's (#67).
 */
export function WorkflowPage({ workflowId }: { readonly workflowId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const [diagramView, setDiagramView] = useDiagramView();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const refuses = useAccessRefusal();
  const workflow = useQuery(workflowQueryOptions(api, scope, workflowId));
  const versions = useQuery(
    workflowVersionsQueryOptions(api, scope, workflowId),
  );
  const agents = useQuery(libraryAgentsQueryOptions(api, scope));
  const agentList = agents.data?.items ?? [];
  const agentVersionReads = useQueries({
    queries: agentList.map((agent) =>
      agentVersionsQueryOptions(api, scope, agent.id)
    ),
  });
  // The version being viewed is the page's address, so it can be shared.
  const viewing = (useSearch({ strict: false }) as { version?: string })
    .version ?? null;
  const setViewing = (versionId: string) =>
    void navigate({
      to: "/library/workflows/$workflowId",
      params: { workflowId },
      search: { version: versionId },
      replace: true,
    });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const askedSeat = (useSearch({ strict: false }) as { seat?: string })
    .seat ?? null;
  const pickSeat = (seat: string) =>
    void navigate({
      to: "/library/workflows/$workflowId",
      params: { workflowId },
      search: { ...(viewing === null ? {} : { version: viewing }), seat },
      replace: true,
      resetScroll: false,
    });
  // What an export left out, said once after the file is saved (#431).
  const [exported, setExported] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const moreTrigger = useRef<HTMLButtonElement | null>(null);

  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["protected"] });
  const organizationId = scope.organizationId as string;

  const activate = useMutation({
    mutationKey: ["workflowActivations.create"],
    mutationFn: async (
      { current, versionId }: {
        current: WorkflowDefinitionResponse;
        versionId: string;
      },
    ) => {
      const result = await api.activateWorkflowVersion({
        organizationId,
        id: current.id,
        versionId,
        version: current.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      const used = all.find((version) => version.id === versionId);
      const wasInUse = all.find((version) =>
        version.id === current.activeVersionId
      );
      if (used !== undefined && wasInUse !== undefined) {
        await rewriteLeftover({ used, wasInUse });
      }
      return result.data;
    },
    onSettled: refresh,
  });
  const [draftKept, setDraftKept] = useState<Replaced | null>(null);
  const [rewriting, setRewriting] = useState(false);
  const rewriteLeftover = async (replaced: Replaced) => {
    const leftover = leftoverDraftOf(all, replaced.wasInUse);
    if (leftover === undefined) {
      setDraftKept(null);
      return;
    }
    setRewriting(true);
    const written = await rewriteDraft(
      api,
      organizationId,
      workflowId,
      leftover,
      replaced.used,
    );
    setDraftKept(written ? null : replaced);
    setRewriting(false);
    refresh();
  };
  const update = useMutation({
    mutationKey: ["workflows.update"],
    mutationFn: async (
      { current, input }: {
        current: WorkflowDefinitionResponse;
        input: { name?: string; enabled?: boolean };
      },
    ) => {
      const result = await api.updateWorkflow({
        organizationId,
        id: current.id,
        input,
        version: current.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: refresh,
  });
  const pending = activate.isPending || update.isPending;

  const open = (next: Dialog) => {
    opener.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setFailure(null);
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
    setTried(false);
    focusAfterPaint(() => opener.current);
  };
  const run = async (change: () => Promise<unknown>, done: () => void) => {
    setFailure(null);
    try {
      await change();
      done();
    } catch (error) {
      setFailure(failureOf(error));
    }
  };

  const loadFailure = workflow.isError
    ? workflow.error
    : versions.isError
    ? versions.error
    : undefined;
  const forbidden = loadFailure !== undefined && refuses(loadFailure);
  const notFound = !forbidden && loadFailure !== undefined &&
    failureStatus(loadFailure) === 404;
  const loading = loadFailure === undefined &&
    (workflow.isPending || versions.isPending);
  const current = workflow.data;
  const all = newestFirst(versions.data?.items ?? []);
  const unlisted = current?.visibility === "unlisted";
  const library = useLibraryListing(current, versions.data?.items);
  const versionsTruncated = versions.data?.truncated === true;
  const activeId = current?.activeVersionId ?? null;
  const shown = all.find((version) => version.id === viewing) ??
    defaultVersion(all, activeId);
  // Which agent each step runs, and whether that could be read at all: the
  // card says it in a second line so a read-only page loses nothing.
  const bindings = useMemo(() => {
    const byAgent = new Map<string, readonly AgentVersionResponse[]>();
    agentList.forEach((agent, index) => {
      byAgent.set(agent.id, agentVersionReads[index]?.data?.items ?? []);
    });
    return agentBindings(agentList, byAgent);
  }, [agentList, agentVersionReads]);
  const agentReads: "pending" | "failed" | "ready" = agents.isError ||
      agentVersionReads.some((read) =>
        read.isError || read.data?.truncated === true
      )
    ? "failed"
    : agents.isPending || agentVersionReads.some((read) => read.isPending)
    ? "pending"
    : "ready";
  const published = all.filter((version) => version.status === "published");
  // The second line under a card: the agent the step runs, or why that is not
  // known yet. A step with no agent says nothing rather than "Agent: none".
  const agentLine = (id: string): ReactNode | undefined => {
    const step = stepsOfTree(tree).find((one) => one.id === id);
    if (step === undefined || step.agentVersionId === null) return undefined;
    if (agentReads === "pending") return undefined;
    if (agentReads === "failed") {
      return translate("library.workflow.steps.agentUnreadable" as never);
    }
    const binding = bindings.get(step.agentVersionId);
    if (binding === undefined) {
      return translate("library.workflow.steps.agentUnknown" as never);
    }
    return translate("library.workflow.steps.agent" as never, {
      name: binding.agentName,
      version: binding.revision,
    });
  };
  const newestPublished = published[0] ?? null;
  const noneInUse = !unlisted && current !== undefined && current.enabled &&
    activeId === null && newestPublished !== null;
  const draftOnly = !unlisted && current !== undefined && current.enabled &&
    activeId === null && newestPublished === null && all.length > 0;

  const exportVersion = (version: WorkflowVersionResponse) => {
    const link = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([version.sourceYaml], { type: "application/yaml" }),
    );
    link.href = url;
    link.download = exportFileName(current?.slug ?? "", version.revision);
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    void sayWhatExportLeftOut(version);
  };

  // A private skill is not in the file: say how many, and for which steps the
  // person who imports it will be asked to choose one. The file is already saved,
  // so a failed read says nothing rather than getting in the way.
  const sayWhatExportLeftOut = async (version: WorkflowVersionResponse) => {
    setExported(null);
    try {
      const read = await queryClient.fetchQuery(
        workflowVersionSkillsQueryOptions(
          api,
          scope,
          workflowId,
          version.id,
          version.digest,
        ),
      );
      const left = read.items.filter((item) => item.scope === "personal");
      if (left.length === 0) return;
      const paths = new Set(left.map((item) => item.stepPath));
      const spec = version.normalizedSpec as { steps?: unknown } | null;
      const ids = Array.isArray(spec?.steps)
        ? spec.steps.map((raw: unknown) => (raw as { id?: unknown })?.id)
        : [];
      const drawn = stepsOfTree(treeOf(version.normalizedSpec));
      const names = [...paths].map((path) => {
        const index = Number(path.replace("/steps/", ""));
        const step = drawn.find((one) => one.id === ids[index]);
        return step === undefined ? null : stepName(step, translate);
      });
      setExported(
        translate("library.workflow.export.privateSkills" as never, {
          count: left.length,
          steps: paths.size,
          step: names[0] ?? "",
        } as never),
      );
    } catch {
      // The file is saved; the note is a courtesy.
    }
  };

  const workflowOn = current?.enabled !== false;
  const versionRow = (version: WorkflowVersionResponse, sheet: boolean) => (
    <VersionRow
      key={version.id}
      version={version}
      activeId={activeId}
      workflowOn={workflowOn}
      shownId={shown?.id ?? null}
      sheet={sheet}
      date={date}
      onUse={canManage && !unlisted && canUse(version, activeId)
        ? () => open({ kind: "use", version })
        : null}
      useDisabled={offline || pending}
      onView={() => {
        setViewing(version.id);
        if (sheet) close();
      }}
      viewHref={`/library/workflows/${workflowId}?version=${version.id}`}
      extra={sheet
        ? (
          <Button
            variant="ghost"
            onClick={() => exportVersion(version)}
          >
            {translate("library.workflow.export")}
          </Button>
        )
        : null}
    />
  );

  const failureNotice = failure === null
    ? null
    : (
      <ArtifactNotice tone={failure === "conflict" ? "warning" : "error"}>
        {translate(`library.workflow.${failure}` as never)}
      </ArtifactNotice>
    );

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <SkillCrumbs
        label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: "/library", label: translate("library.title" as never) },
          {
            label: current?.name ??
              translate("library.workflow.breadcrumb" as never),
          },
        ]}
      />
    </ShellSlot>
  );

  if (loading) {
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="workflow-page" variant="wide">
          <PageHeader
            variant="list"
            flush
            title={translate("library.workflow.breadcrumb" as never)}
          />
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
  if (current === undefined || loadFailure !== undefined) {
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="workflow-page" variant="wide">
          <PageHeader
            variant="list"
            flush
            title={translate("library.workflow.breadcrumb" as never)}
          />
          {notFound
            ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {translate("library.workflow.notFound.title" as never)}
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
            : forbidden
            ? <NoAccess page={translate("library.title" as never)} />
            : (
              <LoadFailed
                error={loadFailure}
                title={translate(
                  (asyncKindForError(loadFailure) === "offline"
                    ? "library.offlineTitle"
                    : "library.error.title") as never,
                )}
                description={translate(
                  (asyncKindForError(loadFailure) === "offline"
                    ? "library.offlineDescription"
                    : "library.error.description") as never,
                )}
                action={
                  <Button
                    variant="outline"
                    onClick={() => {
                      void workflow.refetch();
                      void versions.refetch();
                    }}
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

  // The same tree the editor draws, so a step Bakery cannot read keeps its
  // place here instead of vanishing (design-ux's ruling on #67).
  const tree = treeOf(shown?.normalizedSpec);
  const memorySeats = memorySeatsOf(shown?.normalizedSpec);
  const shownStart = startCardOf(startsOfVersion(shown?.starts), translate);
  const badge = !current.enabled
    ? (
      <Badge variant="secondary">
        {translate("library.badge.turnedOff" as never)}
      </Badge>
    )
    : activeId === null
    ? unlisted
      ? null
      : (
        <Badge variant="outline" className="border-warning/40 text-warning">
          {translate("library.badge.noVersionInUse" as never)}
        </Badge>
      )
    : (
      <Badge variant="outline" className="border-success/40 text-success">
        {translate("library.badge.inUse" as never)}
      </Badge>
    );
  const menuItems = [
    ...(canManage
      ? [{
        id: "edit",
        label: translate("library.workflow.edit" as never),
        disabled: offline || shown === null,
      }]
      : []),
    ...(canManage
      ? [{
        id: "rename",
        label: translate("library.workflow.rename" as never),
        disabled: offline || pending,
      }]
      : []),
    ...(canManage
      ? [{
        id: "copy",
        label: translate("library.workflow.makeCopy" as never),
        disabled: offline || pending || shown === null,
      }]
      : []),
    ...(canManage && library.savable !== undefined
      ? [{
        id: "library",
        label: translate("library.workflow.editor.unlisted.menu"),
        disabled: offline || pending,
      }]
      : []),
    {
      id: "export",
      label: translate("library.workflow.export" as never),
      disabled: shown === null,
    },
    ...(canManage
      ? [{
        id: current.enabled ? "off" : "on",
        label: translate(
          (current.enabled
            ? "library.workflow.turnOff"
            : "library.workflow.turnOn") as never,
        ),
        disabled: offline || pending,
      }]
      : []),
  ];

  const choose = (id: string) => {
    const trigger = moreTrigger.current;
    setMenuOpen(false);
    if (id === "export" && shown !== null) {
      exportVersion(shown);
    } else if (id === "edit" && shown !== null) {
      void navigate({
        to: "/library/workflows/$workflowId/edit",
        params: { workflowId },
      });
    } else if (id === "rename") {
      setName(current.name);
      open({ kind: "rename" });
    } else if (id === "copy") {
      open({ kind: "copy" });
    } else if (id === "library" && library.savable !== undefined) {
      open({ kind: "library", versionId: library.savable.id });
    } else if (id === "off") {
      open({ kind: "off" });
    } else if (id === "on") {
      void run(
        () => update.mutateAsync({ current, input: { enabled: true } }),
        () => undefined,
      );
    }
    if (trigger !== null && id !== "on" && id !== "export") {
      opener.current = trigger;
    }
  };
  const moreLabel = translate("library.workflow.moreNamed" as never, {
    name: current.name,
  });
  const moreMenu = (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <Button ref={moreTrigger} variant="outline">
          {translate("library.workflow.more" as never)}
          <span className="sr-only">
            {translate("library.workflow.moreAbout" as never, {
              name: current.name,
            })}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={moreLabel} className="w-56 p-1">
        <div aria-label={moreLabel} className="flex flex-col" role="group">
          {menuItems.map((item) => (
            <Button
              className="justify-start"
              disabled={item.disabled}
              key={item.id}
              onClick={() => choose(item.id)}
              variant="ghost"
            >
              {item.label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );

  return (
    <>
      {breadcrumbs}
      <SettingsContent data-testid="workflow-page" variant="wide">
        <PageHeader
          variant="list"
          flush
          title={current.name}
          subtitle={
            <div className="flex flex-col gap-2">
              {current.description !== null && current.description !== ""
                ? (
                  <p className="text-sm text-foreground/70">
                    {current.description}
                  </p>
                )
                : null}
              {badge === null
                ? null
                : (
                  <div className="flex flex-wrap items-center gap-2">
                    {badge}
                  </div>
                )}
            </div>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {canManage && shown !== null
                ? (
                  <RouterLink
                    to="/library/workflows/$workflowId/edit"
                    params={{ workflowId }}
                    variant="primaryButton"
                  >
                    {translate("library.workflow.edit" as never)}
                  </RouterLink>
                )
                : null}
              {moreMenu}
            </div>
          }
          heroActions
        />
        <div className="flex flex-col gap-6">
          {!canManage
            ? (
              <ArtifactNotice tone="information">
                {translate("library.workflow.adminOnly" as never)}
              </ArtifactNotice>
            )
            : null}
          {viewing !== null && !all.some((version) => version.id === viewing)
            ? (
              <ArtifactNotice tone="information">
                {translate(
                  (activeId === null
                    ? "library.workflow.versions.unknownNewest"
                    : "library.workflow.versions.unknownInUse") as never,
                )}
              </ArtifactNotice>
            )
            : null}
          {draftKept === null ? null : (
            <DraftKeptNotice
              onRetry={() => void rewriteLeftover(draftKept)}
              pending={rewriting}
              version={draftKept.used.revision}
            />
          )}
          {exported === null ? null : (
            <AppToast
              dismissLabel={translate("core.actions.dismiss")}
              message={exported}
              onDismiss={() => setExported(null)}
              tone="success"
            />
          )}
          {dialog === null ? failureNotice : null}
          <LibraryListingNotice
            canSave={access.data === undefined || canManage}
            conversationId={current.origin?.conversationId ?? null}
            listing={library.listing}
          />
          {noneInUse
            ? (
              <ArtifactNotice
                tone="warning"
                actionAtEnd
                action={canManage && newestPublished !== null
                  ? (
                    <Button
                      variant="outline"
                      disabled={offline || pending}
                      onClick={() =>
                        open({ kind: "use", version: newestPublished })}
                    >
                      {translate(
                        "library.workflow.versions.useNamed" as never,
                        { version: newestPublished.revision },
                      )}
                    </Button>
                  )
                  : undefined}
              >
                {translate("library.workflow.noneInUse" as never)}
              </ArtifactNotice>
            )
            : null}
          {draftOnly
            ? (
              <p className="text-sm text-foreground/70">
                {translate("library.workflow.draftOnly" as never)}
              </p>
            )
            : null}
          <SkillPanel
            data-testid="workflow-steps"
            action={
              <DiagramViewSwitch
                onChange={setDiagramView}
                view={diagramView}
              />
            }
            title={shown === null
              ? translate("library.workflow.versions.none" as never)
              : translate("library.workflow.steps.title" as never, {
                version: shown.revision,
              })}
          >
            <WorkflowDiagram
              {...(shownStart === undefined ? {} : { start: shownStart })}
              tree={tree}
              selectedId={null}
              problems={EMPTY_PROBLEMS}
              canManage={false}
              editable={false}
              readOnlyPage
              onAdd={() => {}}
              onSelect={() => {}}
              onViewAsCode={() => {
                if (shown !== null) exportVersion(shown);
              }}
              onPick={() => {}}
              onPickClose={() => {}}
              detail={(_uses, id) => agentLine(id)}
              agentName={(agentVersionId) =>
                bindings.get(agentVersionId)?.agentName}
              view={diagramView}
            />
          </SkillPanel>
          {memorySeats.length === 0 ? null : (
            <SeatMemorySection
              asked={askedSeat}
              canRetire={canManage}
              onPick={pickSeat}
              seats={memorySeats}
              workflowId={workflowId}
            />
          )}
          <SkillPanel
            data-testid="workflow-versions"
            title={translate("library.workflow.versions.title" as never)}
          >
            <p className="text-sm text-foreground/70">
              {translate("library.workflow.steps.never" as never)}
            </p>
            {versionsTruncated
              ? (
                <ArtifactNotice tone="warning">
                  {translate("library.workflow.versions.truncated" as never)}
                </ArtifactNotice>
              )
              : null}
            {all.length === 0
              ? (
                <p className="text-sm text-foreground/70">
                  {translate("library.workflow.versions.none" as never)}
                </p>
              )
              : (
                <div className="flex flex-col" role="list">
                  {all.slice(0, CARD_VERSIONS).map((version) => (
                    <div key={version.id} role="listitem">
                      {versionRow(version, false)}
                    </div>
                  ))}
                </div>
              )}
            {all.length > CARD_VERSIONS
              ? (
                <Button
                  variant="ghost"
                  onClick={() => open({ kind: "all" })}
                >
                  {translate("library.workflow.versions.showAll" as never, {
                    count: all.length,
                  })}
                </Button>
              )
              : null}
          </SkillPanel>
        </div>
      </SettingsContent>

      {dialog?.kind === "use"
        ? (
          <UseVersionConfirm
            version={dialog.version}
            pending={activate.isPending}
            onCancel={close}
            onConfirm={() =>
              void run(
                () =>
                  activate.mutateAsync({
                    current,
                    versionId: dialog.version.id,
                  }),
                close,
              )}
          >
            {failureNotice}
          </UseVersionConfirm>
        )
        : null}
      {dialog?.kind === "off"
        ? (
          <ArtifactAlertDialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            busy={update.isPending}
            title={translate("library.workflow.turnOff.title" as never, {
              name: current.name,
            })}
            cancelAction={
              <Button variant="outline" onClick={close}>
                {translate("core.actions.cancel")}
              </Button>
            }
            confirmAction={
              <Button
                disabled={pending}
                onClick={() =>
                  void run(
                    () =>
                      update.mutateAsync({
                        current,
                        input: { enabled: false },
                      }),
                    close,
                  )}
              >
                {translate("library.workflow.turnOff" as never)}
              </Button>
            }
          >
            <p>{translate("library.workflow.turnOff.body" as never)}</p>
            {failureNotice}
          </ArtifactAlertDialog>
        )
        : null}
      {dialog?.kind === "rename"
        ? (
          <Dialog
            open
            onOpenChange={(next) => !next && !pending && close()}
          >
            <DialogContent
              aria-busy={update.isPending || undefined}
              aria-describedby={undefined}
              showCloseButton={false}
            >
              <DialogHeader>
                <DialogTitle>
                  {translate("library.workflow.renameDialog.title" as never)}
                </DialogTitle>
              </DialogHeader>
              <form
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  setTried(true);
                  if (name.trim() === "") return;
                  void run(
                    () =>
                      update.mutateAsync({
                        current,
                        input: { name: name.trim() },
                      }),
                    close,
                  );
                }}
              >
                <div className="flex flex-col gap-4">
                  <FormField
                    label={translate(
                      "library.workflow.renameDialog.name" as never,
                    )}
                    htmlFor="workflow-rename"
                    required
                    error={tried && name.trim() === ""
                      ? translate(
                        "library.workflow.renameDialog.empty" as never,
                      )
                      : undefined}
                  >
                    <Input
                      id="workflow-rename"
                      name="name"
                      type="text"
                      autoComplete="off"
                      value={name}
                      aria-invalid={tried && name.trim() === "" || undefined}
                      onChange={(event) =>
                        setName(event.target.value.slice(0, 200))}
                    />
                  </FormField>
                  {failureNotice}
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      onClick={close}
                    >
                      {translate("core.actions.cancel")}
                    </Button>
                    <Button type="submit" disabled={pending}>
                      {translate("library.workflow.renameDialog.save" as never)}
                    </Button>
                  </DialogFooter>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )
        : null}
      {dialog?.kind === "copy" && shown !== null
        ? (
          <MakeCopyDialog
            source={versionSource(current, shown)}
            onClose={close}
            onMade={(made) => {
              setDialog(null);
              void navigate({
                to: "/library/workflows/$workflowId",
                params: { workflowId: made.id },
              });
            }}
          />
        )
        : null}
      {dialog?.kind === "library"
        ? (
          <SaveToLibraryDialog
            onClose={close}
            takenSlugs={library.takenSlugs}
            versionId={dialog.versionId}
            workflow={current}
          />
        )
        : null}
      {dialog?.kind === "all"
        ? (
          <Dialog open onOpenChange={(next) => !next && close()}>
            <DialogContent
              aria-describedby={undefined}
              className="max-h-svh overflow-y-auto sm:max-w-2xl"
              showCloseButton={false}
            >
              <DialogHeader className="pr-10">
                <DialogTitle>
                  {translate("library.workflow.versions.allTitle" as never, {
                    name: current.name,
                  })}
                </DialogTitle>
              </DialogHeader>
              <DialogClose asChild>
                <Button
                  aria-label={translate("core.actions.close")}
                  className="absolute top-4 right-4"
                  size="icon-sm"
                  variant="ghost"
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </DialogClose>
              {versionsTruncated
                ? (
                  <ArtifactNotice tone="warning">
                    {translate("library.workflow.versions.truncated" as never)}
                  </ArtifactNotice>
                )
                : null}
              <div className="flex flex-col" role="list">
                {all.map((version) => (
                  <div key={version.id} role="listitem">
                    {versionRow(version, true)}
                  </div>
                ))}
              </div>
            </DialogContent>
          </Dialog>
        )
        : null}
    </>
  );
}
