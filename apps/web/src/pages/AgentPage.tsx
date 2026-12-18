import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { FormField } from "@/components/form-field";
import { DataText, Panel } from "@/components/page-layout";
import { LoadFailedState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StackedRow } from "@/components/ui/data-table";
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
import { InlineLink } from "@/components/ui/inline-link";
import { DescriptionList, DetailRow } from "@/components/ui/description-list";
import { Input } from "@/components/ui/input";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  AgentDefinitionResponse,
  AgentVersionResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  agentQueryOptions,
  agentVersionsQueryOptions,
  effectiveAccessQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  defaultVersion,
  displayAgentName,
  newestFirst,
  summaryOf,
} from "./library/agent-state.ts";
import { AgentSkills } from "./library/AgentSkills.tsx";
import { definitionBadge } from "./library/library-state.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";

const CARD_VERSIONS = 5;

type Dialog =
  | { readonly kind: "use"; readonly version: AgentVersionResponse }
  | { readonly kind: "off" }
  | { readonly kind: "rename" }
  | { readonly kind: "all" }
  | null;

type Failure = "conflict" | "offline" | "failed" | null;

function failureOf(error: unknown): Exclude<Failure, null> {
  if (asyncKindForError(error) === "offline") return "offline";
  const status = failureStatus(error);
  return status === 409 || status === 412 ? "conflict" : "failed";
}

export function AgentPage({ agentId }: { readonly agentId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const offline = useConnectivity() === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const canManage = access.data?.role === "admin";
  const agent = useQuery(agentQueryOptions(api, scope, agentId));
  const versions = useQuery(agentVersionsQueryOptions(api, scope, agentId));
  const viewing = (useSearch({ strict: false }) as { version?: string })
    .version ?? null;
  const setViewing = (versionId: string) =>
    void navigate({
      to: "/library/agents/$agentId",
      params: { agentId },
      search: { version: versionId },
      replace: true,
    });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [failure, setFailure] = useState<Failure>(null);
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const moreTrigger = useRef<HTMLButtonElement | null>(null);
  const organizationId = scope.organizationId as string;

  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["protected"] });

  const activate = useMutation({
    mutationKey: ["agents.activateVersion"],
    mutationFn: async (
      { current, versionId }: {
        current: AgentDefinitionResponse;
        versionId: string;
      },
    ) => {
      const result = await api.activateAgentVersion({
        organizationId,
        id: current.id,
        versionId,
        version: current.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: refresh,
  });
  const update = useMutation({
    mutationKey: ["agents.update"],
    mutationFn: async (
      { current, input }: {
        current: AgentDefinitionResponse;
        input: { name?: string; enabled?: boolean };
      },
    ) => {
      const result = await api.updateAgent({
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

  const loadFailure = agent.isError ? agent.error : undefined;
  const refuses = useAccessRefusal();
  const forbidden = loadFailure !== undefined && refuses(loadFailure);
  const notFound = !forbidden && loadFailure !== undefined &&
    failureStatus(loadFailure) === 404;
  const loading = loadFailure === undefined && agent.isPending;
  const versionsRegion = (id: string, title: string) =>
    versions.isPending
      ? (
        <Panel data-testid={id} title={title}>
          <LoadingArea>
            <div
              aria-busy="true"
              aria-label={translate("library.agent.loading" as never)}
              className="flex flex-col gap-2"
              data-testid={`${id}-loading`}
              role="status"
            >
              <Skeleton className="h-10 w-full motion-reduce:animate-none" />
              <Skeleton className="h-10 w-full motion-reduce:animate-none" />
            </div>
          </LoadingArea>
        </Panel>
      )
      : versions.isError
      ? (
        <Panel data-testid={id} title={title}>
          <LoadFailedState
            size="panel"
            title={translate(
              (asyncKindForError(versions.error) === "offline"
                ? "library.offlineTitle"
                : "library.error.title") as never,
            )}
            description={translate(
              (asyncKindForError(versions.error) === "offline"
                ? "library.offlineDescription"
                : "library.error.description") as never,
            )}
            action={{
              label: translate("library.retry" as never),
              onClick: () => void versions.refetch(),
            }}
          />
        </Panel>
      )
      : null;
  const current = agent.data;
  const shownAs = (agentName: string) =>
    displayAgentName(agentName, translate("library.agent.unnamed" as never));
  const all = newestFirst(versions.data?.items ?? []);
  const versionsTruncated = versions.data?.truncated === true;
  const activeId = current?.activeVersionId ?? null;
  const shown = all.find((version) => version.id === viewing) ??
    defaultVersion(all, activeId);
  const newest = all[0] ?? null;
  const noneInUse = current !== undefined && current.enabled &&
    activeId === null && newest !== null;

  const failureNotice = failure === null
    ? null
    : (
      <ArtifactNotice tone={failure === "conflict" ? "warning" : "error"}>
        {translate(`library.workflow.${failure}` as never)}
      </ArtifactNotice>
    );
  const harnessLabel = (harness: string | null) =>
    harness === null ? translate("library.agent.notSet" as never) : ({
      claude_code: "Claude Code",
      codex: "Codex",
      pi: "Pi",
      mastra: "Mastra",
    } as Record<string, string>)[harness] ?? harness;
  const helpLabel = (key: "tools" | "prompts") => (
    <span className="flex flex-wrap items-center gap-2" data-hung-tip>
      {translate(`library.agent.${key}` as never)}
      <HelpTip label={translate(`library.agent.${key}` as never)}>
        {translate(`library.agent.${key}.help` as never)}
      </HelpTip>
    </span>
  );
  const names = (list: readonly string[]) =>
    list.length === 0
      ? translate("library.agent.none" as never)
      : <DataText>{list.join(", ")}</DataText>;

  const stateBadge = (version: AgentVersionResponse) =>
    version.id === activeId
      ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{translate("library.workflow.versions.inUse" as never)}</Badge>
          <HelpTip
            label={translate("library.workflow.versions.inUse" as never)}
          >
            {translate("library.workflow.versions.inUseHelp" as never)}
          </HelpTip>
        </div>
      )
      : undefined;

  const versionRow = (version: AgentVersionResponse, sheet: boolean) => {
    const inUse = version.id === activeId;
    const isShown = shown?.id === version.id;
    return (
      <div
        key={version.id}
        data-version-id={version.id}
        data-version-state={inUse ? "inUse" : "other"}
      >
        <StackedRow
          flush
          title={translate("library.workflow.versions.row" as never, {
            version: version.revision,
          })}
          status={stateBadge(version)}
        >
          <div className="flex flex-col gap-2">
            <p className="text-xs text-foreground/70">
              {translate("library.workflow.versions.created" as never, {
                date: date(version.createdAt),
              })}
            </p>
            {sheet
              ? (
                <p className="text-xs text-foreground/70">
                  {translate("library.workflow.versions.fingerprint" as never)}
                  {": "}
                  <DataText>{version.digest.slice(0, 12)}</DataText>
                </p>
              )
              : null}
            <div className="flex flex-wrap items-center gap-2">
              {canManage && !inUse
                ? (
                  <Button
                    variant="outline"
                    disabled={offline || pending}
                    onClick={() => open({ kind: "use", version })}
                  >
                    {translate("library.workflow.versions.use" as never)}
                  </Button>
                )
                : null}
              {isShown
                ? (
                  <p className="text-sm text-foreground/70">
                    {translate("library.workflow.versions.shown" as never)}
                  </p>
                )
                : (
                  <div
                    className="flex flex-wrap items-center gap-2"
                    data-view-link=""
                  >
                    <InlineLink
                      href={`/library/agents/${agentId}?version=${version.id}`}
                      aria-label={translate(
                        "library.workflow.versions.viewNamed" as never,
                        { version: version.revision },
                      )}
                      onClick={(event) => {
                        event.preventDefault();
                        setViewing(version.id);
                        if (sheet) close();
                      }}
                    >
                      {translate("library.workflow.versions.view" as never)}
                    </InlineLink>
                  </div>
                )}
            </div>
          </div>
        </StackedRow>
      </div>
    );
  };

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
          {
            href: "/library?tab=agents",
            label: translate("library.title" as never),
          },
          {
            label: current === undefined
              ? translate("library.agent.breadcrumb" as never)
              : shownAs(current.name),
          },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <PageHeader
      variant="list"
      flush
      title={translate("library.agent.breadcrumb" as never)}
    />
  );

  if (loading) {
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="agent-page" variant="wide">
          {heading}
          <LoadingArea page>
            <div className="flex flex-col gap-4" aria-busy="true">
              <p className="text-sm text-foreground/70" role="status">
                {translate("library.agent.loading" as never)}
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
        <SettingsContent data-testid="agent-page" variant="wide">
          {heading}
          {notFound
            ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    {translate("library.agent.notFound.title" as never)}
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
                      void navigate(leaveDeadEnd({
                        to: "/library",
                        search: { tab: "agents" },
                      }))}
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
                      void agent.refetch();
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

  const badge = definitionBadge(current);
  const summary = shown === null ? null : summaryOf(shown);
  const menuItems = canManage
    ? [
      {
        id: "rename",
        label: translate("library.workflow.rename" as never),
        disabled: offline || pending,
      },
      {
        id: current.enabled ? "off" : "on",
        label: translate(
          (current.enabled
            ? "library.workflow.turnOff"
            : "library.workflow.turnOn") as never,
        ),
        disabled: offline || pending,
      },
    ]
    : [];
  const choose = (id: string) => {
    const trigger = moreTrigger.current;
    setMenuOpen(false);
    if (id === "rename") {
      setName(current.name);
      open({ kind: "rename" });
    } else if (id === "off") {
      open({ kind: "off" });
    } else if (id === "on") {
      void run(
        () => update.mutateAsync({ current, input: { enabled: true } }),
        () => undefined,
      );
    }
    if (trigger !== null && id !== "on") opener.current = trigger;
  };
  const moreLabel = translate("library.workflow.moreNamed" as never, {
    name: shownAs(current.name),
  });
  const moreMenu = menuItems.length === 0
    ? null
    : (
      <Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button ref={moreTrigger} variant="outline">
            {translate("library.workflow.more" as never)}
            <span className="sr-only">
              {translate("library.workflow.moreAbout" as never, {
                name: shownAs(current.name),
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
      <SettingsContent data-testid="agent-page" variant="wide">
        <PageHeader
          variant="list"
          flush
          title={shownAs(current.name)}
          titleTone={current.name.trim() === "" ? "muted" : undefined}
          subtitle={
            <div className="flex flex-col gap-2">
              <p className="text-sm text-foreground/70">
                {current.description === null ||
                    current.description === undefined ||
                    current.description === ""
                  ? translate("library.noDescription" as never)
                  : current.description}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={badge === "inUse" || badge === "noVersionInUse"
                    ? "outline"
                    : "secondary"}
                  className={badge === "inUse"
                    ? "border-success/40 text-success"
                    : badge === "noVersionInUse"
                    ? "border-warning/40 text-warning"
                    : undefined}
                >
                  {translate(`library.badge.${badge}` as never)}
                </Badge>
              </div>
            </div>
          }
          actions={moreMenu}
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
          {dialog === null ? failureNotice : null}
          {noneInUse
            ? (
              <ArtifactNotice
                tone="warning"
                actionAtEnd
                action={canManage && newest !== null
                  ? (
                    <Button
                      variant="outline"
                      disabled={offline || pending}
                      onClick={() => open({ kind: "use", version: newest })}
                    >
                      {translate(
                        "library.workflow.versions.useNamed" as never,
                        { version: newest.revision },
                      )}
                    </Button>
                  )
                  : undefined}
              >
                {translate("library.agent.noneInUse" as never)}
              </ArtifactNotice>
            )
            : null}
          {versions.isPending || versions.isError
            ? versionsRegion(
              "agent-details",
              translate("library.agent.details.heading" as never),
            )
            : shown !== null && (
              <Panel
                data-testid="agent-details"
                title={translate("library.agent.details.title" as never, {
                  version: shown.revision,
                })}
              >
                {summary === null ? null : (
                  <DescriptionList>
                    <DetailRow
                      labelWidth="wide"
                      stackOnPhone
                      label={translate("library.agent.runsOn" as never)}
                    >
                      {harnessLabel(summary.harness)}
                    </DetailRow>
                    <DetailRow
                      labelWidth="wide"
                      stackOnPhone
                      label={translate("library.agent.model" as never)}
                    >
                      {summary.model ??
                        translate("library.agent.notSet" as never)}
                    </DetailRow>
                    <DetailRow
                      labelWidth="wide"
                      stackOnPhone
                      label={helpLabel("tools")}
                    >
                      {names(summary.capabilities)}
                    </DetailRow>
                    <DetailRow
                      labelWidth="wide"
                      stackOnPhone
                      label={helpLabel("prompts")}
                    >
                      {names(summary.prompts)}
                    </DetailRow>
                  </DescriptionList>
                )}
              </Panel>
            )}
          {versions.isPending || versions.isError ? null : (
            <AgentSkills
              agent={current}
              agentName={shownAs(current.name)}
              canManage={canManage}
              offline={offline}
              versions={all}
            />
          )}
          {versions.isPending || versions.isError
            ? versionsRegion(
              "agent-versions",
              translate("library.workflow.versions.title" as never),
            )
            : (
              <Panel
                data-testid="agent-versions"
                title={translate("library.workflow.versions.title" as never)}
              >
                <p className="text-sm text-foreground/70">
                  {translate("library.agent.versions.note" as never)}
                </p>
                {versionsTruncated
                  ? (
                    <ArtifactNotice tone="warning">
                      {translate(
                        "library.workflow.versions.truncated" as never,
                      )}
                    </ArtifactNotice>
                  )
                  : null}
                {all.length === 0
                  ? (
                    <p className="text-sm text-foreground/70">
                      {translate("library.agent.versions.none" as never)}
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
              </Panel>
            )}
        </div>
      </SettingsContent>

      {dialog?.kind === "use"
        ? (
          <ArtifactAlertDialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            busy={activate.isPending}
            title={translate("library.workflow.use.title" as never, {
              version: dialog.version.revision,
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
                      activate.mutateAsync({
                        current,
                        versionId: dialog.version.id,
                      }),
                    close,
                  )}
              >
                {translate("library.workflow.versions.useNamed" as never, {
                  version: dialog.version.revision,
                })}
              </Button>
            }
          >
            <p>
              {translate("library.agent.use.body" as never, {
                version: dialog.version.revision,
              })}
            </p>
            {failureNotice}
          </ArtifactAlertDialog>
        )
        : null}
      {dialog?.kind === "off"
        ? (
          <ArtifactAlertDialog
            open
            onOpenChange={(next) => !next && !pending && close()}
            busy={update.isPending}
            title={translate("library.workflow.turnOff.title" as never, {
              name: shownAs(current.name),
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
                  {translate("library.agent.renameDialog.title" as never)}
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
                    htmlFor="agent-rename"
                    required
                    error={tried && name.trim() === ""
                      ? translate(
                        "library.workflow.renameDialog.empty" as never,
                      )
                      : undefined}
                  >
                    <Input
                      id="agent-rename"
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
                    name: shownAs(current.name),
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
