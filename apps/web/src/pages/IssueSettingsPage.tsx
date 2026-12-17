import { useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { fieldDescription, FormField } from "@/components/form-field";
import {
  DataText,
  Notice,
  PageFrame,
  PageTitle,
} from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { InlineRouterLink } from "../app/router-link.tsx";
import type {
  TicketSourcePersonResponse,
  TicketSourceResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  applicationRepositoryRolesQueryOptions,
  effectiveAccessQueryOptions,
  projectRepositoriesQueryOptions,
  ticketRoutingRulesQueryOptions,
  ticketSourceLabelsQueryOptions,
  ticketSourceQueryOptions,
} from "../api/query.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import {
  automaticSinceOf,
  badgeOf,
  countsOf,
  formOf,
  isDirty,
  isSavable,
  policyOfForm,
  problemsOf,
  type SettingsForm,
} from "./issues/settings-model.ts";
import {
  isRulesDirty,
  isRulesSavable,
  problemsOf as ruleProblemsOf,
  refusalOf,
  type RepositoryFacts,
  rowsOf,
  type RuleRow,
  ruleSetOf,
} from "./issues/routing-model.ts";
import { RoutingRules } from "./issues/RoutingRules.tsx";
import { DEFAULT_AGENTS_REQUIRED, SOURCE_PRESETS } from "./issue-sources.ts";
import { presetCopy } from "./task-composer-labels.ts";
import { LINK_SLOT, withLink } from "./with-link.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const SETTINGS_PATH = "/tasks/issues/settings";

const emptyPerson = (login: string): string => login.trim();

export function IssueSettingsPage({ sourceId }: { sourceId: string }) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const offline = useConnectivity() === "offline";
  const id = useId();
  const source = useQuery(ticketSourceQueryOptions(api, scope, sourceId));
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const principals = useQuery({
    queryKey: protectedQueryKey(scope, "principals.list", {}),
    queryFn: async ({ signal }) => {
      const result = await api.principals.list({
        organizationId: scope.organizationId ?? "",
        signal,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled: Boolean(scope.organizationId),
    retry: false,
  });

  const saved: TicketSourceResponse | null = source.data ?? null;

  // Where the work goes (#69): the rules, the labels GitHub lists, and the
  // repositories of this application with the role each has.
  const rulesRead = useQuery(
    ticketRoutingRulesQueryOptions(api, scope, sourceId),
  );
  const labelsRead = useQuery({
    ...ticketSourceLabelsQueryOptions(api, scope, sourceId),
    enabled: isAdmin && Boolean(scope.organizationId),
  });
  const rolesRead = useQuery({
    ...applicationRepositoryRolesQueryOptions(
      api,
      scope,
      saved?.applicationId ?? "",
    ),
    enabled: saved !== null,
  });
  const repositoriesRead = useQuery(
    projectRepositoriesQueryOptions(api, scope),
  );
  const savedRows = useMemo(() => rowsOf(rulesRead.data), [rulesRead.data]);
  const [rulesDraft, setRulesDraft] = useState<RuleRow[] | null>(null);
  const [rulesNotice, setRulesNotice] = useState<
    { settingsSaved: boolean; reason: string } | null
  >(null);
  const rows = rulesDraft ?? savedRows;
  const repositoryFacts = useMemo(() => {
    const facts = new Map<string, RepositoryFacts>();
    for (const repository of repositoriesRead.data?.items ?? []) {
      if (saved === null || repository.applicationId !== saved.applicationId) {
        continue;
      }
      const role = (rolesRead.data?.items ?? []).find((entry) =>
        entry.repositoryId === repository.id
      )?.role ?? null;
      facts.set(repository.id, {
        id: repository.id,
        archived: repository.archivedAt !== null,
        role,
      });
    }
    return facts;
  }, [repositoriesRead.data, rolesRead.data, saved]);
  const repositoryName = (repositoryId: string) => {
    const repository = repositoriesRead.data?.items.find((entry) =>
      entry.id === repositoryId
    );
    return repository === undefined
      ? repositoryId
      : `${repository.owner}/${repository.name}`;
  };
  const ruleProblems = ruleProblemsOf(rows, repositoryFacts);
  const rulesDirty = isRulesDirty(rows, savedRows);
  const rulesSavable = isRulesSavable(rows, ruleProblems);
  const [draft, setDraft] = useState<SettingsForm | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [previewCounts, setPreviewCounts] = useState<
    ReturnType<
      typeof countsOf
    > | null
  >(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [personLogin, setPersonLogin] = useState("");
  const [personProblem, setPersonProblem] = useState<
    "notFound" | "cannotTrigger" | null
  >(null);
  const [confirming, setConfirming] = useState(false);
  const [workflowError, setWorkflowError] = useState(false);
  const [needsDefaultAgents, setNeedsDefaultAgents] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const needsWorkflowId = useId();
  const workflowErrorId = useId();
  const cancelConfirm = useRef<HTMLButtonElement>(null);
  const [turnedOff, setTurnedOff] = useState(false);
  const [showingIssues, setShowingIssues] = useState(false);

  const shown = draft ?? (saved === null ? null : formOf(saved));
  const dirty = shown !== null && isDirty(shown, saved);
  const problems = shown === null ? {} : problemsOf(shown);
  const anyDirty = dirty || rulesDirty;
  const savable = shown !== null && isSavable(shown) && anyDirty &&
    (!rulesDirty || rulesSavable);

  const edit = (change: Partial<SettingsForm>) => {
    setSaveFailed(false);
    if (shown === null) return;
    setDraft({ ...shown, ...change });
    setSavedNotice(false);
    setConflict(false);
  };

  // One Save: the settings first, then the rules. If the settings save and
  // the rules do not, the person is told so and the rules stay in the form.
  const save = useMutation({
    mutationKey: ["ticketSources.update"],
    mutationFn: async (form: SettingsForm) => {
      if (saved === null) throw new Error("no source");
      let updated: TicketSourceResponse | null = null;
      if (dirty) {
        const result = await api.tickets.updateSource({
          organizationId: scope.organizationId ?? "",
          id: saved.id,
          input: { enabled: form.enabled, policy: policyOfForm(form) },
          version: saved.version,
          idempotencyKey: crypto.randomUUID(),
        });
        if (!result.ok) throw result.error;
        updated = result.data;
      }
      let ruleSet = null;
      let rulesError: unknown = null;
      if (rulesDirty) {
        const result = await api.tickets.replaceRoutingRules({
          organizationId: scope.organizationId ?? "",
          sourceId: saved.id,
          input: ruleSetOf(rows, repositoryFacts),
          version: rulesRead.data?.version ?? 0,
          idempotencyKey: crypto.randomUUID(),
        });
        if (result.ok) ruleSet = result.data;
        else rulesError = result.error;
      }
      return { updated, ruleSet, rulesError };
    },
    onSuccess: ({ updated, ruleSet, rulesError }) => {
      if (updated !== null) {
        queryClient.setQueryData(
          ticketSourceQueryOptions(api, scope, sourceId).queryKey,
          updated,
        );
        setDraft(null);
      }
      if (ruleSet !== null) {
        queryClient.setQueryData(
          ticketRoutingRulesQueryOptions(api, scope, sourceId).queryKey,
          ruleSet,
        );
        setRulesDraft(null);
      }
      setPreviewCounts(null);
      setSaveFailed(false);
      if (rulesError === null) {
        setSavedNotice(true);
        setConflict(false);
        setRulesNotice(null);
      } else {
        const problem = (rulesError as {
          problem?: { status?: number; issueCodes?: readonly string[] };
        })?.problem;
        const stale = problem?.status === 409 || problem?.status === 412;
        setConflict(stale);
        setSavedNotice(false);
        setRulesNotice(
          stale ? null : {
            settingsSaved: updated !== null,
            reason: translate(
              `issues.settings.routing.refusal.${
                refusalOf(problem?.issueCodes) ?? "other"
              }` as never,
            ),
          },
        );
      }
      void queryClient.invalidateQueries({ queryKey: ["protected"] });
    },
    onError: (error) => {
      const problem = (error as {
        problem?: { status?: number; issueCodes?: readonly string[] };
      })?.problem;
      const stale = problem?.status === 409 || problem?.status === 412;
      const needsAgents =
        problem?.issueCodes?.includes(DEFAULT_AGENTS_REQUIRED) === true;
      setConflict(stale);
      setNeedsDefaultAgents(needsAgents);
      setSaveFailed(!stale && !needsAgents);
    },
  });

  const preview = useMutation({
    mutationKey: ["ticketSources.preview"],
    mutationFn: async () => {
      const result = await api.tickets.preview({
        organizationId: scope.organizationId ?? "",
        sourceId,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      const { evaluatedAt, issues } = result.data;
      return countsOf(
        issues.map((issue) => ({
          latestReadiness: { verdict: issue.verdict, evaluatedAt },
        })),
        // Omitted by a server that predates the count: none is claimed.
        result.data.counts.labeledBeforeWindow ?? 0,
      );
    },
    onSuccess: (counts) => {
      setPreviewCounts(counts);
      setPreviewFailed(false);
    },
    onError: () => {
      setPreviewCounts(null);
      setPreviewFailed(true);
    },
  });

  const lookup = useMutation({
    mutationKey: ["ticketSources.lookupPerson"],
    mutationFn: async (login: string) => {
      const result = await api.tickets.lookupPerson({
        organizationId: scope.organizationId ?? "",
        sourceId,
        login,
      });
      if (!result.ok) throw result.error;
      return result.data as TicketSourcePersonResponse;
    },
    onSuccess: (person) => {
      if (!person.canTrigger) {
        setPersonProblem("cannotTrigger");
        return;
      }
      if (shown === null) return;
      setPersonProblem(null);
      setPersonLogin("");
      edit({
        people: [
          ...shown.people,
          { id: person.externalUserId, login: person.login },
        ],
      });
    },
    onError: (error) => {
      const status = (error as { problem?: { status?: number } })?.problem
        ?.status;
      setPersonProblem(status === 404 ? "notFound" : "cannotTrigger");
    },
  });

  const members = useMemo(
    () =>
      (principals.data?.items ?? []).map((member) => ({
        label: member.displayName,
        value: member.id,
      })),
    [principals.data],
  );

  const since = automaticSinceOf(saved);
  const badge = badgeOf(saved);
  const snapshotName = saved?.repositoryId == null
    ? ""
    : repositoryName(saved.repositoryId);
  const labelsDisabled = !isAdmin || save.isPending;

  const confirmMember =
    members.find((one) => one.value === shown?.principalId)?.label ??
      translate("issues.settings.automatic.noMember");
  const discardDraft = () => {
    setDraft(null);
    setRulesDraft(null);
    setSaveFailed(false);
    setRulesNotice(null);
  };

  return (
    <>
      <PageFrame data-testid="issue-settings-page">
        <PageTitle
          title={translate("issues.settings.page.title")}
          subtitle={translate("issues.settings.page.subtitle")}
        />
        {isAdmin === false
          ? (
            <Notice tone="information">
              {translate("issues.settings.adminOnly")}
            </Notice>
          )
          : null}
        {source.isPending
          ? (
            <LoadingArea page>
              <Skeleton className="h-24 w-full" data-shape="surface" />
            </LoadingArea>
          )
          : source.isError
          ? (
            <LoadFailed
              error={source.error}
              title={translate("issues.settings.page.error.title")}
              description={translate("issues.settings.page.error.description")}
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={() => void source.refetch()}
                  type="button"
                  variant="outline"
                >
                  {translate("issues.settings.page.error.retry")}
                </Button>
              }
            />
          )
          : shown === null || saved === null
          ? (
            <NothingHereState
              title={translate("issues.settings.page.missing.title")}
              description={translate(
                "issues.settings.page.missing.description",
              )}
              action={{
                label: translate("issues.settings.page.missing.back"),
                onClick: () => void navigate({ to: SETTINGS_PATH }),
              }}
            />
          )
          : (
            <>
              {savedNotice
                ? (
                  <Notice tone="success">
                    {translate("issues.settings.saved")}
                  </Notice>
                )
                : null}
              {conflict
                ? (
                  <Notice
                    tone="error"
                    action={
                      <Button
                        className="pointer-coarse:h-11"
                        onClick={() => void source.refetch()}
                        type="button"
                        variant="outline"
                      >
                        {translate("issues.settings.conflict.reload")}
                      </Button>
                    }
                  >
                    {translate("issues.settings.conflict.body")}
                  </Notice>
                )
                : null}

              {rulesNotice !== null
                ? (
                  <Notice tone="error">
                    {translate(
                      (rulesNotice.settingsSaved
                        ? "issues.settings.routing.notSaved"
                        : "issues.settings.routing.notSavedAlone") as never,
                      { reason: rulesNotice.reason },
                    )}
                  </Notice>
                )
                : null}

              <section
                className="flex flex-col gap-4"
                data-testid="issue-settings-taking"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={badge === "working"
                      ? "secondary"
                      : badge === "reconnecting"
                      ? "destructive"
                      : "outline"}
                  >
                    {translate(`issues.settings.badge.${badge}` as never)}
                  </Badge>
                </div>
                <div className="flex items-center gap-3">
                  <Switch
                    checked={shown.enabled}
                    disabled={labelsDisabled}
                    id={`${id}-taking`}
                    onCheckedChange={(checked) => edit({ enabled: checked })}
                  />
                  <Label htmlFor={`${id}-taking`}>
                    {translate("issues.settings.taking.label")}
                  </Label>
                </div>
                <p className="m-0 text-sm text-muted-foreground">
                  {translate(
                    shown.enabled
                      ? "issues.settings.taking.on"
                      : "issues.settings.taking.off",
                  )}
                </p>
              </section>

              <section
                className="flex flex-col gap-4"
                data-testid="issue-settings-labels"
              >
                <h2 className="m-0 text-base font-medium">
                  {translate("issues.settings.labels.title")}
                </h2>
                <FormField
                  error={problems.start === undefined ? undefined : translate(
                    `issues.settings.labels.problem.${problems.start}` as never,
                  )}
                  hint={translate("issues.settings.labels.start.hint")}
                  htmlFor={`${id}-start`}
                  label={translate("issues.settings.labels.start")}
                  required
                >
                  <Input
                    aria-describedby={fieldDescription(
                      `${id}-start`,
                      problems.start,
                      true,
                    )}
                    aria-invalid={problems.start !== undefined || undefined}
                    autoComplete="off"
                    disabled={labelsDisabled}
                    id={`${id}-start`}
                    name="startLabel"
                    onChange={(event) =>
                      edit({ start: event.currentTarget.value.slice(0, 50) })}
                    type="text"
                    value={shown.start}
                  />
                </FormField>
                <div className="flex items-center gap-3">
                  <Checkbox
                    checked={shown.planOnly}
                    disabled={labelsDisabled}
                    id={`${id}-plan-only-use`}
                    onCheckedChange={(checked) =>
                      edit({ planOnly: checked === true })}
                  />
                  <Label htmlFor={`${id}-plan-only-use`}>
                    {translate("issues.settings.labels.planOnly.use")}
                  </Label>
                </div>
                {shown.planOnly
                  ? (
                    <FormField
                      error={problems.planOnlyLabel === undefined
                        ? undefined
                        : translate(
                          `issues.settings.labels.problem.${problems.planOnlyLabel}` as never,
                        )}
                      hint={translate("issues.settings.labels.planOnly.hint")}
                      htmlFor={`${id}-plan-only`}
                      label={
                        <>
                          {translate("issues.settings.labels.planOnly")}
                          <span className="font-normal text-muted-foreground">
                            {translate("issues.settings.labels.optional")}
                          </span>
                        </>
                      }
                    >
                      <Input
                        aria-describedby={fieldDescription(
                          `${id}-plan-only`,
                          problems.planOnlyLabel,
                          true,
                        )}
                        aria-invalid={problems.planOnlyLabel !== undefined ||
                          undefined}
                        autoComplete="off"
                        disabled={labelsDisabled}
                        id={`${id}-plan-only`}
                        name="planOnlyLabel"
                        onChange={(event) =>
                          edit({
                            planOnlyLabel: event.currentTarget.value.slice(
                              0,
                              50,
                            ),
                          })}
                        type="text"
                        value={shown.planOnlyLabel}
                      />
                    </FormField>
                  )
                  : null}
                <FormField
                  error={problems.hold === undefined ? undefined : translate(
                    `issues.settings.labels.problem.${problems.hold}` as never,
                  )}
                  hint={translate("issues.settings.labels.hold.hint")}
                  htmlFor={`${id}-hold`}
                  label={translate("issues.settings.labels.hold")}
                  required
                >
                  <Input
                    aria-describedby={fieldDescription(
                      `${id}-hold`,
                      problems.hold,
                      true,
                    )}
                    aria-invalid={problems.hold !== undefined || undefined}
                    autoComplete="off"
                    disabled={labelsDisabled}
                    id={`${id}-hold`}
                    name="holdLabel"
                    onChange={(event) =>
                      edit({ hold: event.currentTarget.value.slice(0, 50) })}
                    type="text"
                    value={shown.hold}
                  />
                </FormField>
                {problems.sameLabels
                  ? (
                    <p
                      className="m-0 text-sm text-muted-foreground"
                      role="alert"
                    >
                      {translate("issues.settings.labels.same")}
                    </p>
                  )
                  : null}
                <p className="m-0 text-sm text-muted-foreground">
                  {translate("issues.settings.labels.plainText")}
                </p>
              </section>

              <section
                className="flex flex-col gap-4"
                data-testid="issue-settings-before"
              >
                <h2 className="m-0 text-base font-medium">
                  {translate("issues.settings.before.title")}
                </h2>
                <div className="flex items-center gap-3">
                  <Checkbox
                    checked={shown.requireAcceptanceCriteria}
                    disabled={labelsDisabled}
                    id={`${id}-criteria`}
                    onCheckedChange={(checked) =>
                      edit({ requireAcceptanceCriteria: checked === true })}
                  />
                  <Label htmlFor={`${id}-criteria`}>
                    {translate("issues.settings.before.criteria")}
                  </Label>
                </div>
                <p className="m-0 text-sm text-muted-foreground">
                  {translate("issues.settings.before.criteria.hint")}
                </p>
                <RadioGroup
                  disabled={labelsDisabled}
                  name={`${id}-approval`}
                  onValueChange={(value) =>
                    edit({
                      approval: value === "automatic"
                        ? "automatic"
                        : "human_approval",
                    })}
                  value={shown.approval}
                >
                  <div className="flex items-start gap-3 rounded-lg border p-3">
                    <RadioGroupItem
                      aria-describedby={`${id}-approval-human-description`}
                      className="mt-0.5"
                      id={`${id}-approval-human`}
                      value="human_approval"
                    />
                    <div className="flex min-w-0 flex-col gap-1">
                      <Label htmlFor={`${id}-approval-human`}>
                        {translate("issues.settings.before.human")}
                      </Label>
                      <p
                        className="m-0 text-sm text-muted-foreground"
                        id={`${id}-approval-human-description`}
                      >
                        {translate("issues.settings.before.human.description")}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-3 rounded-lg border p-3">
                    <RadioGroupItem
                      aria-describedby={`${id}-approval-automatic-description`}
                      className="mt-0.5"
                      id={`${id}-approval-automatic`}
                      value="automatic"
                    />
                    <div className="flex min-w-0 flex-col gap-1">
                      <Label htmlFor={`${id}-approval-automatic`}>
                        {translate(
                          shown.preset === "content-factory"
                            ? "issues.settings.before.automaticAny"
                            : "issues.settings.before.automatic",
                        )}
                      </Label>
                      <p
                        className="m-0 text-sm text-muted-foreground"
                        id={`${id}-approval-automatic-description`}
                      >
                        {translate(
                          "issues.settings.before.automatic.description",
                        )}
                      </p>
                    </div>
                  </div>
                </RadioGroup>
              </section>

              <section
                className="flex flex-col gap-2"
                data-testid="issue-settings-workflow"
              >
                <h2 className="m-0 text-base font-medium">
                  {translate("issues.settings.workflow.title")}
                </h2>
                {isAdmin
                  ? (
                    <>
                      <p className="m-0 text-sm text-muted-foreground">
                        {translate("issues.settings.workflow.help")}
                      </p>
                      <Label className="sr-only" htmlFor={`${id}-workflow`}>
                        {translate("issues.settings.workflow.title")}
                      </Label>
                      <NativeSelect
                        aria-describedby={needsDefaultAgents &&
                            shown.preset === "content-factory"
                          ? workflowErrorId
                          : undefined}
                        aria-invalid={(needsDefaultAgents &&
                          shown.preset === "content-factory") || undefined}
                        disabled={save.isPending}
                        id={`${id}-workflow`}
                        onChange={(event) => {
                          const chosen =
                            SOURCE_PRESETS.find((id) =>
                              id === event.currentTarget.value
                            ) ?? null;
                          setWorkflowError(false);
                          setNeedsDefaultAgents(false);
                          if (chosen === null && shown.automatic) {
                            setTurnedOff(true);
                            edit({ preset: null, automatic: false });
                            return;
                          }
                          setTurnedOff(false);
                          edit({ preset: chosen });
                        }}
                        value={shown.preset ?? ""}
                      >
                        {[
                          {
                            label: translate("issues.settings.workflow.none"),
                            value: "",
                          },
                          ...SOURCE_PRESETS.map((id) => ({
                            label: presetCopy(translate, id).title,
                            value: id,
                          })).sort((a, b) => a.label.localeCompare(b.label)),
                        ].map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </NativeSelect>
                      {needsDefaultAgents && shown.preset === "content-factory"
                        ? (
                          <p
                            className="m-0 text-xs text-destructive"
                            id={workflowErrorId}
                            role="alert"
                          >
                            {withLink(
                              translate(
                                "issues.settings.workflow.needsDefaultAgents",
                                { defaultAgents: LINK_SLOT },
                              ),
                              <InlineRouterLink to="/settings/organization/default-agents">
                                {translate(
                                  "issues.settings.workflow.defaultAgentsPage",
                                )}
                              </InlineRouterLink>,
                            )}
                          </p>
                        )
                        : null}
                      <p className="m-0 text-xs text-muted-foreground">
                        {shown.preset === null
                          ? translate("issues.settings.workflow.noneHint")
                          : shown.preset === "content-factory"
                          ? translate(
                            "issues.settings.workflow.contentFactoryHint",
                            { repository: snapshotName },
                          )
                          : presetCopy(translate, shown.preset).description}
                      </p>
                    </>
                  )
                  : (
                    <p className="m-0 text-sm text-muted-foreground">
                      {shown.preset === null
                        ? translate("issues.settings.workflow.runsNone")
                        : translate("issues.settings.workflow.runs", {
                          workflow: presetCopy(translate, shown.preset).title,
                        })}
                    </p>
                  )}
              </section>

              <section
                className="flex flex-col gap-4"
                data-testid="issue-settings-automatic"
              >
                <h2 className="m-0 text-base font-medium">
                  {translate("issues.settings.automatic.title")}
                </h2>
                <div className="flex items-center gap-3">
                  <Switch
                    aria-describedby={workflowError && shown.preset === null
                      ? needsWorkflowId
                      : undefined}
                    checked={shown.automatic}
                    disabled={labelsDisabled}
                    id={`${id}-automatic`}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        if (shown.preset === null) {
                          setWorkflowError(true);
                          return;
                        }
                        setConfirming(true);
                        return;
                      }
                      edit({ automatic: false });
                    }}
                  />
                  <Label htmlFor={`${id}-automatic`}>
                    {translate("issues.settings.automatic.switch", {
                      label: shown.start,
                    })}
                  </Label>
                </div>
                {workflowError && shown.preset === null
                  ? (
                    <Notice id={needsWorkflowId} role="alert" tone="error">
                      {translate("issues.settings.automatic.needsWorkflow")}
                    </Notice>
                  )
                  : null}
                {turnedOff && !shown.automatic && dirty
                  ? (
                    <Notice role="status" tone="information">
                      {translate("issues.settings.automatic.turnedOff")}
                    </Notice>
                  )
                  : null}
                {shown.automatic
                  ? (
                    <>
                      <p className="m-0 text-sm text-muted-foreground">
                        {since === null
                          ? translate("issues.settings.automatic.unsaved")
                          : translate("issues.settings.automatic.since", {
                            date: new Date(since).toLocaleDateString(),
                          })}
                      </p>
                      <div className="flex flex-col gap-2">
                        <span className="text-sm font-medium">
                          {translate("issues.settings.automatic.people")}
                        </span>
                        {shown.people.length === 0
                          ? (
                            <p className="m-0 text-sm text-muted-foreground">
                              {translate(
                                "issues.settings.automatic.people.none",
                              )}
                            </p>
                          )
                          : (
                            <div className="flex flex-wrap items-center gap-2">
                              {shown.people.map((person) => (
                                <div
                                  className="flex items-center gap-1"
                                  key={person.id}
                                >
                                  <Badge variant="secondary">
                                    {person.login ?? person.id}
                                  </Badge>
                                  <Button
                                    aria-label={translate(
                                      "issues.settings.automatic.people.remove",
                                      { login: person.login ?? person.id },
                                    )}
                                    className="pointer-coarse:size-11"
                                    disabled={labelsDisabled}
                                    onClick={() =>
                                      edit({
                                        people: shown.people.filter((one) =>
                                          one.id !== person.id
                                        ),
                                      })}
                                    size="icon-xs"
                                    type="button"
                                    variant="ghost"
                                  >
                                    ×
                                  </Button>
                                </div>
                              ))}
                            </div>
                          )}
                        <div className="flex flex-wrap items-end gap-2">
                          <div className="flex min-w-0 flex-col gap-2">
                            <Label htmlFor={`${id}-person`}>
                              {translate(
                                "issues.settings.automatic.people.placeholder",
                              )}
                            </Label>
                            <Input
                              aria-describedby={`${id}-person-hint`}
                              aria-invalid={personProblem !== null || undefined}
                              autoComplete="off"
                              disabled={labelsDisabled || lookup.isPending}
                              id={`${id}-person`}
                              name="personLogin"
                              onChange={(event) =>
                                setPersonLogin(event.currentTarget.value)}
                              type="text"
                              value={personLogin}
                            />
                          </div>
                          <Button
                            className="pointer-coarse:h-11"
                            disabled={labelsDisabled || lookup.isPending ||
                              emptyPerson(personLogin) === ""}
                            onClick={() =>
                              lookup.mutate(emptyPerson(personLogin))}
                            type="button"
                            variant="outline"
                          >
                            {translate("issues.settings.automatic.people.add")}
                          </Button>
                        </div>
                        {personProblem === null
                          ? (
                            <p
                              className="m-0 text-sm text-muted-foreground"
                              id={`${id}-person-hint`}
                            >
                              {translate(
                                "issues.settings.automatic.people.hint",
                              )}
                            </p>
                          )
                          : (
                            <p
                              className="m-0 text-sm text-muted-foreground"
                              id={`${id}-person-hint`}
                              role="alert"
                            >
                              {translate(
                                `issues.settings.automatic.people.problem.${personProblem}` as never,
                              )}
                            </p>
                          )}
                      </div>
                      <div className="flex min-w-0 flex-col gap-2">
                        <Label htmlFor={`${id}-runs-as`}>
                          {translate("issues.settings.automatic.runsAs")}
                        </Label>
                        <NativeSelect
                          aria-describedby={`${id}-runs-as-hint`}
                          disabled={labelsDisabled}
                          id={`${id}-runs-as`}
                          onChange={(event) =>
                            edit({ principalId: event.currentTarget.value })}
                          value={shown.principalId ?? ""}
                        >
                          {members.map((member) => (
                            <option key={member.value} value={member.value}>
                              {member.label}
                            </option>
                          ))}
                        </NativeSelect>
                        <p
                          className="m-0 text-sm text-muted-foreground"
                          id={`${id}-runs-as-hint`}
                        >
                          {translate("issues.settings.automatic.runsAs.hint")}
                        </p>
                      </div>
                    </>
                  )
                  : null}
              </section>

              <RoutingRules
                disabled={labelsDisabled}
                home={snapshotName}
                labels={labelsRead.isPending || !isAdmin
                  ? { state: "loading" }
                  : labelsRead.isError
                  ? { state: "error", retry: () => void labelsRead.refetch() }
                  : { state: "ready", items: labelsRead.data?.items ?? [] }}
                onChange={(next) => {
                  setRulesDraft(next);
                  setSavedNotice(false);
                  setRulesNotice(null);
                  setConflict(false);
                }}
                problems={ruleProblems}
                repositories={repositoryFacts}
                repositoryName={repositoryName}
                rows={rows}
              />

              <section
                className="flex flex-col gap-4"
                data-testid="issue-settings-preview"
              >
                <h2 className="m-0 text-base font-medium">
                  {translate("issues.settings.preview.title")}
                </h2>
                <p className="m-0 text-sm text-muted-foreground">
                  {dirty
                    ? translate("issues.settings.preview.saveFirst")
                    : translate("issues.settings.preview.saved")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    className="pointer-coarse:h-11"
                    disabled={offline || dirty || preview.isPending}
                    onClick={() => preview.mutate()}
                    type="button"
                    variant="outline"
                  >
                    {translate("issues.settings.preview.run")}
                  </Button>
                  {previewCounts === null ? null : (
                    <Button
                      className="pointer-coarse:h-11"
                      onClick={() => setShowingIssues(true)}
                      type="button"
                      variant="outline"
                    >
                      {translate("issues.settings.preview.seeIssues")}
                    </Button>
                  )}
                </div>
                {preview.isPending
                  ? <Skeleton className="h-9 w-full" data-shape="row" />
                  : previewFailed
                  ? (
                    <Notice tone="warning">
                      {translate("issues.settings.preview.unavailable")}
                    </Notice>
                  )
                  : previewCounts === null
                  ? null
                  : (
                    <div className="flex flex-col gap-2">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                        {([
                          ["canStart", previewCounts.canStart],
                          ["waiting", previewCounts.waiting],
                          ["cannotStart", previewCounts.cannotStart],
                        ] as const).map(([key, count]) => (
                          <div className="flex flex-col gap-1" key={key}>
                            <DataText className="text-base">
                              {String(count)}
                            </DataText>
                            <span className="text-sm text-muted-foreground">
                              {translate(`issues.settings.preview.${key}`)}
                            </span>
                          </div>
                        ))}
                      </div>
                      <p className="m-0 text-sm text-muted-foreground">
                        {previewCounts.evaluatedAt === null
                          ? translate("issues.settings.preview.neverRead")
                          : translate("issues.settings.preview.readAt", {
                            time: new Date(previewCounts.evaluatedAt)
                              .toLocaleString(),
                          })}
                      </p>
                      {previewCounts.labeledBeforeWindow > 0
                        ? (
                          <p
                            className="m-0 text-sm"
                            data-testid="issue-settings-before-window"
                          >
                            {translate(
                              (previewCounts.labeledBeforeWindow === 1
                                ? "issues.settings.preview.beforeWindow.one"
                                : "issues.settings.preview.beforeWindow.many") as never,
                              {
                                count: previewCounts.labeledBeforeWindow,
                                label: shown.start,
                              },
                            )}
                          </p>
                        )
                        : null}
                      <p className="m-0 text-sm text-muted-foreground">
                        {translate("issues.settings.preview.nothingStarts")}
                      </p>
                    </div>
                  )}
              </section>

              {showingIssues && previewCounts !== null
                ? (
                  <Sheet onOpenChange={setShowingIssues} open>
                    <SheetContent>
                      <SheetHeader>
                        <SheetTitle>
                          {translate("issues.settings.preview.sheetTitle")}
                        </SheetTitle>
                        <SheetDescription>
                          {translate("issues.settings.preview.sheetBody")}
                        </SheetDescription>
                      </SheetHeader>
                      <div className="flex flex-col gap-2 px-4">
                        <Button
                          className="pointer-coarse:h-11"
                          onClick={() =>
                            void navigate({
                              to: "/tasks/issues",
                              search: { choose: undefined },
                            })}
                          type="button"
                          variant="outline"
                        >
                          {translate("issues.settings.preview.seeIssues")}
                        </Button>
                      </div>
                    </SheetContent>
                  </Sheet>
                )
                : null}

              {saveFailed && anyDirty
                ? (
                  <Notice tone="error">
                    {translate("issues.settings.saveFailed")}
                  </Notice>
                )
                : null}
              {anyDirty
                ? (
                  <div
                    className="sticky bottom-0 z-10 flex flex-col gap-3 rounded-lg border bg-background p-4 shadow-sm md:flex-row md:items-center md:justify-between"
                    data-slot="draft-bar"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-sm font-medium">
                        {translate("issues.settings.draft.summary")}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {translate("issues.settings.draft.detail")}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        className="pointer-coarse:h-11"
                        onClick={discardDraft}
                        type="button"
                        variant="outline"
                      >
                        {translate("issues.settings.draft.discard")}
                      </Button>
                      <Button
                        className="pointer-coarse:h-11"
                        disabled={!savable || offline || save.isPending}
                        onClick={() => save.mutate(shown)}
                        type="button"
                      >
                        {translate("issues.settings.draft.save")}
                      </Button>
                    </div>
                  </div>
                )
                : null}
              <LeaveGuard
                copy={{
                  title: "issues.settings.leave.title",
                  body: "issues.settings.leave.body",
                  stay: "issues.settings.leave.stay",
                  confirm: "issues.settings.leave.confirm",
                }}
                count={anyDirty ? 1 : 0}
                discard={() => {
                  setDraft(null);
                  setRulesDraft(null);
                  setSaveFailed(false);
                }}
                path={SETTINGS_PATH}
              />
            </>
          )}
      </PageFrame>
      {confirming && shown !== null
        ? (
          <Dialog
            onOpenChange={(open) => !open && setConfirming(false)}
            open
          >
            <DialogContent
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                cancelConfirm.current?.focus();
              }}
              role="alertdialog"
              showCloseButton={false}
            >
              <DialogHeader>
                <DialogTitle>
                  {translate("issues.settings.automatic.confirm.title")}
                </DialogTitle>
                <DialogDescription>
                  {translate("issues.settings.automatic.confirm.body", {
                    label: shown.start,
                    member: confirmMember,
                  })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  className="pointer-coarse:h-11"
                  onClick={() => setConfirming(false)}
                  ref={cancelConfirm}
                  type="button"
                  variant="outline"
                >
                  {translate("issues.settings.automatic.confirm.cancel")}
                </Button>
                <Button
                  className="pointer-coarse:h-11"
                  onClick={() => {
                    setConfirming(false);
                    edit({ automatic: true });
                  }}
                  type="button"
                  variant="destructive"
                >
                  {translate("issues.settings.automatic.confirm.confirm")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )
        : null}
    </>
  );
}
