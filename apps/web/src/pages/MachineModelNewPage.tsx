import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { Loader2Icon } from "lucide-react";
import { FormField, fieldDescription } from "@/components/form-field";
import { NothingHereState } from "@/components/states";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
  SettingsSection,
} from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  providerRoutesListQueryOptions,
  workerComponentsListQueryOptions,
  workerProviderBindingsListQueryOptions,
  workerQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { formatMachineDate } from "./MachinesPage.tsx";
import { MACHINES_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { agentRows, paidPerUse } from "./machine-agents.ts";
import {
  agentChoosable,
  createRefusal,
  type DraftError,
  type DraftField,
  EMPTY_DRAFT,
  type ModelDraft,
  validateDraft,
} from "./machine-models.ts";
import { codingAgents, hasReportedInventory } from "./machine-state.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

type Say = (key: string, arguments_?: MessageArguments) => string;

const ANOTHER_PROVIDER = "__another__";

function AgentOption(
  { name, value, checked, disabled, onChange, title, description }: {
    readonly name: string;
    readonly value: string;
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onChange: () => void;
    readonly title: string;
    readonly description?: string;
  },
) {
  const id = useId();
  return (
    <label
      className={cn(
        "flex items-start gap-3 rounded-lg border border-border px-4 py-3",
        checked && !disabled && "border-primary bg-primary/5",
        disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer",
      )}
      data-slot="agent-option"
      data-state={disabled ? "disabled" : checked ? "selected" : "default"}
    >
      <input
        type="radio"
        className="mt-0.5 size-4 accent-primary"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-description` : undefined}
      />
      <span className="flex flex-col gap-0.5">
        <span id={`${id}-title`} className="text-sm font-medium">{title}</span>
        {description
          ? (
            <span
              id={`${id}-description`}
              className="text-xs text-muted-foreground"
            >
              {description}
            </span>
          )
          : null}
      </span>
    </label>
  );
}

export function MachineModelNewPage(
  { machineId }: { readonly machineId: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const say: Say = (key, arguments_) =>
    translate(key as MessageKey, arguments_);
  useRestoreOrganizationScope();
  const worker = useQuery(workerQueryOptions(api, scope, machineId));
  const offline = useConnectivity({
    refetch: worker.refetch,
    refetching: worker.isFetching,
    dataUpdatedAt: worker.dataUpdatedAt,
  }) === "offline";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const bindings = useQuery({
    ...workerProviderBindingsListQueryOptions(api, scope, machineId),
    enabled: isAdmin,
  });
  const components = useQuery(
    workerComponentsListQueryOptions(api, scope, machineId),
  );
  const routes = useQuery({
    ...providerRoutesListQueryOptions(api, scope),
    enabled: isAdmin,
  });

  const [draft, setDraft] = useState<ModelDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<Partial<Record<DraftField, DraftError>>>(
    {},
  );
  const [failed, setFailed] = useState<"failed" | "changed" | null>(null);
  const [saving, setSaving] = useState(false);

  const rows = agentRows(
    codingAgents(worker.data?.capabilities),
    bindings.data?.items ?? [],
    components.data?.items ?? [],
    new Set(),
    hasReportedInventory(worker.data),
  );
  const providers = [
    ...new Set([
      ...(bindings.data?.items ?? []).map((binding) => binding.provider),
      ...(routes.data?.items ?? []).map((route) => route.provider),
    ]),
  ].filter((name) => name !== "").sort();
  const other = draft.provider === ANOTHER_PROVIDER;
  const chosen = rows.find((row) => row.agent === draft.agent) ?? null;
  const machineName = worker.data?.name ?? machineId;

  const set = (patch: Partial<ModelDraft>) => {
    setDraft({ ...draft, ...patch });
    setFailed(null);
  };
  const fieldError = (field: DraftField): string | undefined => {
    const error = errors[field];
    return error === undefined
      ? undefined
      : say(`machines.models.new.error.${field === "agent" ? "agent" : error}`);
  };
  const back = () =>
    void navigate({
      to: "/machines/$machineId/models",
      params: { machineId },
      search: {},
    });

  const submit = async () => {
    const result = validateDraft(
      { ...draft, provider: other ? "" : draft.provider },
      rows,
    );
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    if (!scope.organizationId) return;
    setSaving(true);
    const created = await api.providerRoutes.create({
      organizationId: scope.organizationId,
      input: result.input,
      idempotencyKey: crypto.randomUUID(),
    });
    setSaving(false);
    if (created.ok) {
      await queryClient.invalidateQueries({
        queryKey: [
          "protected",
          scope.sessionGeneration,
          scope.organizationId ?? "none",
          "providerRoutes.list",
        ],
      });
      void navigate({
        to: "/machines/$machineId/models",
        params: { machineId },
        search: { added: true },
      });
      return;
    }
    const refusal = createRefusal(
      created.error.kind === "problem" ? created.error.problem : null,
    );
    if (refusal.kind === "field") {
      setErrors({ [refusal.field]: refusal.error });
    } else {
      setFailed(refusal.kind);
    }
  };

  const unreadable = access.isError || worker.isError ||
    (isAdmin && (bindings.isError || components.isError));
  const reading = access.isPending || worker.isPending ||
    (isAdmin && (bindings.isPending || components.isPending));
  const content = unreadable
    ? (
      <LoadFailed
        error={access.error ?? worker.error ?? bindings.error ??
          components.error}
        title={say("machines.models.new.loadFailed")}
        description=""
        action={
          <Button
            variant="outline"
            onClick={() => {
              void access.refetch();
              void worker.refetch();
              if (isAdmin) {
                void bindings.refetch();
                void components.refetch();
              }
            }}
          >
            {say("machines.models.retry")}
          </Button>
        }
      />
    )
    : reading
    ? (
      <LoadingArea page>
        <div aria-busy="true">
          <ArtifactNotice tone="information">
            {say("machines.loading")}
          </ArtifactNotice>
        </div>
      </LoadingArea>
    )
    : !isAdmin
    ? (
      <NothingHereState
        size="panel"
        title={say("machines.models.new.forbidden")}
        action={{ label: say("machines.models.new.back"), onClick: back }}
      />
    )
    : (
      <form
        data-testid="machine-model-new"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-6">
          <SettingsSection
            title={say("machines.models.new.agentSection")}
            variant="stack"
          >
            <p className="text-sm text-muted-foreground">
              {say("machines.models.new.agentHelp")}
            </p>
            <div
              className="flex flex-col gap-2"
              role="radiogroup"
              aria-label={say("machines.models.new.agentSection")}
            >
              {rows.map((row) => (
                <div key={row.agent} className="flex flex-col gap-2">
                  <AgentOption
                    name="machine-model-agent"
                    value={row.agent}
                    checked={draft.agent === row.agent}
                    disabled={!agentChoosable(row)}
                    onChange={() =>
                      set({ agent: row.agent })}
                    title={say(`machines.agent.${row.agent}`)}
                    description={agentChoosable(row)
                      ? undefined
                      : say("machines.models.new.agentNotSignedIn")}
                  />
                  {!agentChoosable(row)
                    ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={offline}
                          onClick={() =>
                            void navigate({
                              to: "/machines/$machineId",
                              params: { machineId },
                              search: { signIn: row.agent },
                            })}
                        >
                          {say("machines.models.new.signInAgent", {
                            agent: say(`machines.agent.${row.agent}`),
                          })}
                        </Button>
                      </div>
                    )
                    : null}
                </div>
              ))}
            </div>
            {errors.agent
              ? (
                <p
                  className="text-sm text-destructive"
                  data-slot="field-error"
                  role="alert"
                >
                  {fieldError("agent")}
                </p>
              )
              : null}
          </SettingsSection>
          <SettingsSection
            title={say("machines.models.new.modelSection")}
            variant="stack"
          >
            <Combobox
              id="machine-model-provider"
              width="short"
              label={say("machines.models.new.provider")}
              required
              error={errors.provider && !other
                ? fieldError("provider")
                : undefined}
              value={draft.provider}
              onChange={(event) => set({ provider: event.target.value })}
              options={[
                { value: "", label: "" },
                ...providers.map((name) => ({ value: name, label: name })),
                {
                  value: ANOTHER_PROVIDER,
                  label: say("machines.models.new.anotherProvider"),
                },
              ]}
            />
            {other
              ? (
                <div className="sm:max-w-80">
                  <FormField
                    label={say("machines.models.new.providerName")}
                    htmlFor="machine-model-provider-name"
                    error={fieldError("provider")}
                    required
                  >
                    <Input
                      id="machine-model-provider-name"
                      name="providerName"
                      type="text"
                      autoComplete="off"
                      required
                      aria-invalid={errors.provider !== undefined || undefined}
                      aria-describedby={fieldDescription(
                        "machine-model-provider-name",
                        fieldError("provider"),
                        undefined,
                      )}
                      value={draft.otherProvider}
                      onChange={(event) =>
                        set({ otherProvider: event.currentTarget.value })}
                    />
                  </FormField>
                </div>
              )
              : null}
            <div className="sm:max-w-80">
              <FormField
                label={say("machines.models.new.model")}
                hint={say("machines.models.new.modelHelp")}
                htmlFor="machine-model-name"
                error={fieldError("model")}
                required
              >
                <Input
                  id="machine-model-name"
                  name="model"
                  type="text"
                  autoComplete="off"
                  required
                  aria-invalid={errors.model !== undefined || undefined}
                  aria-describedby={fieldDescription(
                    "machine-model-name",
                    fieldError("model"),
                    say("machines.models.new.modelHelp"),
                  )}
                  value={draft.model}
                  onChange={(event) =>
                    set({ model: event.currentTarget.value })}
                />
              </FormField>
            </div>
            <div>
              <FormField
                label={say("machines.models.new.endpoint")}
                htmlFor="machine-model-endpoint"
                error={fieldError("endpoint")}
                required
              >
                <Input
                  id="machine-model-endpoint"
                  name="endpoint"
                  type="text"
                  autoComplete="off"
                  inputMode="url"
                  required
                  aria-invalid={errors.endpoint !== undefined || undefined}
                  aria-describedby={fieldDescription(
                    "machine-model-endpoint",
                    fieldError("endpoint"),
                    undefined,
                  )}
                  value={draft.endpoint}
                  onChange={(event) =>
                    set({ endpoint: event.currentTarget.value })}
                />
              </FormField>
            </div>
            <div className="sm:max-w-80">
              <FormField
                label={say("machines.models.new.region")}
                hint={say("machines.models.new.regionHelp")}
                htmlFor="machine-model-region"
                error={fieldError("region")}
              >
                <Input
                  id="machine-model-region"
                  name="region"
                  type="text"
                  autoComplete="off"
                  aria-invalid={errors.region !== undefined || undefined}
                  aria-describedby={fieldDescription(
                    "machine-model-region",
                    fieldError("region"),
                    say("machines.models.new.regionHelp"),
                  )}
                  value={draft.region}
                  onChange={(event) =>
                    set({ region: event.currentTarget.value })}
                />
              </FormField>
            </div>
          </SettingsSection>
          <SettingsSection
            title={say("machines.models.new.paidSection")}
            variant="stack"
          >
            {chosen === null ? null : (
              <p className="text-sm">
                {say(
                  paidPerUse(chosen)
                    ? "machines.agents.paidPerUse"
                    : "machines.models.new.paidBySubscription",
                  { agent: say(`machines.agent.${chosen.agent}`) },
                )}
              </p>
            )}
            {chosen === null && rows.some(paidPerUse)
              ? (
                <p className="text-sm text-muted-foreground">
                  {say("machines.models.new.paidChooseAgent")}
                </p>
              )
              : chosen !== null && paidPerUse(chosen)
              ? null
              : (
                <p className="text-sm text-muted-foreground">
                  {say("machines.agents.apiKeyLater")}
                </p>
              )}
          </SettingsSection>
          <ArtifactNotice tone="information">
            {say("machines.models.new.fixedNotice")}
          </ArtifactNotice>
          {failed === "failed"
            ? (
              <ArtifactNotice tone="error">
                {say("machines.models.new.failed")}
              </ArtifactNotice>
            )
            : failed === "changed"
            ? (
              <ArtifactNotice tone="warning">
                {say("machines.models.new.changed")}
              </ArtifactNotice>
            )
            : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="outline" onClick={back}>
              {say("machines.models.new.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={offline || saving}
              aria-busy={saving || undefined}
            >
              {saving
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {saving
                ? say("machines.models.new.submitting")
                : say("machines.models.new.submit")}
            </Button>
          </div>
        </div>
      </form>
    );

  return (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
          aria-label={say("shell.navigation.breadcrumb")}
          items={[
            { href: MACHINES_HOME, label: say("shell.navigation.machines") },
            { href: `${MACHINES_HOME}/${machineId}`, label: machineName },
            { label: say("machines.models.new.title") },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="machine-model-new-page" variant="form">
        <PageHeader
          flush
          variant="list"
          title={say("machines.models.new.title")}
        />
        {offline && worker.data && !reading
          ? (
            <ArtifactNotice tone="warning">
              {say("machines.offline.lastUpdated", {
                time: formatMachineDate(
                  new Date(worker.dataUpdatedAt).toISOString(),
                  locale,
                  timeZone,
                  say("machines.never"),
                ),
              })}
            </ArtifactNotice>
          )
          : null}
        {isAdmin
          ? (
            <p className="text-sm text-muted-foreground">
              {say("machines.models.new.intro")}
            </p>
          )
          : null}
        {content}
      </SettingsContent>
    </>
  );
}
