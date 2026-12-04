import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import * as UI from "@bakery/ui";
import type {
  PluginAuthoringRunCreateInput,
  PluginAuthoringRunResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  pluginAuthoringRunQueryOptions,
  pluginInstallsQueryOptions,
  pluginPackagesQueryOptions,
  pluginVersionsQueryOptions,
} from "../api/query.ts";
import {
  asyncKindForError,
  failureStatus,
  isForbiddenFailure,
} from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import {
  checkAuthoringForm,
  DEFAULT_BUDGET,
  DEFAULT_TRIES,
  newPermissions,
  TRY_CHOICES,
} from "../app/plugin-authoring.ts";
import {
  authoringRunOf,
  capabilitiesOf,
  mayInstall,
  PLUGIN_CAPABILITIES,
  type PluginActor,
  type PluginCapability,
} from "../app/plugins.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { AuthoringResult } from "./plugins/AuthoringResult.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

const PLUGINS_PATH = "/settings/organization/plugins";
const LOST_STATUSES = [502, 503, 504];

function BuildingStatus() {
  const { translate } = useI18n();
  const [seconds, setSeconds] = useState(0);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = globalThis.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => globalThis.clearInterval(timer);
  }, []);
  useEffect(() => {
    focusAfterPaint(() => status.current);
  }, []);
  return (
    <UI.Stack gap="standard" data-testid="authoring-building">
      <div ref={status} role="status" tabIndex={-1}>
        <UI.Stack gap="tight">
          <UI.Inline gap="compact">
            <UI.Spinner />
            <UI.Text>
              {translate("settings.plugins.create.building.status")}
            </UI.Text>
          </UI.Inline>
          <UI.Text variant="muted">
            {translate("settings.plugins.create.building.elapsed", {
              minutes: Math.floor(seconds / 60),
            })}
          </UI.Text>
        </UI.Stack>
      </div>
      <UI.Text variant="muted">
        {translate("settings.plugins.create.building.keepOpen")}
      </UI.Text>
    </UI.Stack>
  );
}

export function PluginAuthoringPage(
  { installId }: { readonly installId?: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const session = useSession();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const organizationId = scope.organizationId as string;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const packages = useQuery(pluginPackagesQueryOptions(api, scope));
  const installs = useQuery(pluginInstallsQueryOptions(api, scope));
  const base = installId === undefined
    ? undefined
    : installs.data?.items.find((item) => item.id === installId);
  const baseVersions = useQuery({
    ...pluginVersionsQueryOptions(api, scope, base?.pluginPackageId ?? ""),
    enabled: base !== undefined && Boolean(scope.organizationId),
  });
  const baseVersion = baseVersions.data?.items.find((item) =>
    item.id === base?.pluginVersionId
  );
  const earlier = useQuery(
    pluginAuthoringRunQueryOptions(
      api,
      scope,
      baseVersion === undefined ? "" : authoringRunOf(baseVersion) ?? "",
    ),
  );
  const baseName =
    packages.data?.items.find((item) => item.id === base?.pluginPackageId)
      ?.displayName ?? "";

  const [request, setRequest] = useState("");
  const [picked, setPicked] = useState<readonly PluginCapability[] | null>(
    null,
  );
  const [budget, setBudget] = useState(DEFAULT_BUDGET);
  const [tries, setTries] = useState<number>(DEFAULT_TRIES);
  const [showErrors, setShowErrors] = useState(false);
  const [before, setBefore] = useState<readonly PluginCapability[]>([]);
  const checklist = useRef<HTMLFieldSetElement>(null);

  const currentCapabilities = baseVersion === undefined
    ? []
    : capabilitiesOf(baseVersion);
  const ticked = picked ?? currentCapabilities;
  const checked = checkAuthoringForm(
    { request, capabilities: ticked, budget, tries },
    installId,
  );
  const errors = showErrors && !checked.ok ? checked.errors : {};

  const author = useMutation({
    mutationKey: ["pluginAuthoringRuns.create"],
    mutationFn: async (input: PluginAuthoringRunCreateInput) => {
      const result = await api.plugins.author({
        organizationId,
        input,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const actor: PluginActor = {
    role: access.data?.role ?? null,
    principalId: session.identity?.principalId ?? null,
  };
  const mayAuthor = access.data === undefined || mayInstall("personal", actor);
  const revising = installId !== undefined;
  const loading = revising &&
    (installs.isPending || packages.isPending ||
      (base !== undefined && baseVersions.isPending));
  const revisable = base !== undefined && base.scope === "personal" &&
    base.ownerPrincipalId === session.identity?.principalId &&
    baseVersion !== undefined && authoringRunOf(baseVersion) !== null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!checked.ok) {
      setShowErrors(true);
      focusAfterPaint(() =>
        checked.errors.request
          ? document.getElementById("authoring-request")
          : checked.errors.capabilities
          ? checklist.current?.querySelector<HTMLElement>("input")
          : document.getElementById("authoring-budget")
      );
      return;
    }
    setBefore(currentCapabilities);
    author.mutate(checked.input);
  };
  const toggle = (capability: PluginCapability, on: boolean) =>
    setPicked(
      PLUGIN_CAPABILITIES.filter((item) =>
        item === capability ? on : ticked.includes(item)
      ),
    );
  const backToForm = () => author.reset();
  const raiseLimit = () => {
    author.reset();
    focusAfterPaint(() => document.getElementById("authoring-budget"));
  };
  const added = revising ? newPermissions(currentCapabilities, ticked) : [];

  const run: PluginAuthoringRunResponse | undefined = author.data;
  const failure = author.error;
  const lost = failure !== null &&
    (asyncKindForError(failure) === "offline" ||
      LOST_STATUSES.includes(failureStatus(failure) ?? 0));

  const title = revising
    ? translate("settings.plugins.create.changeTitle", { name: baseName })
    : translate("settings.plugins.create.title");

  const exampleKeys = [
    "settings.plugins.create.request.example1",
    "settings.plugins.create.request.example2",
  ] as const;

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            {
              href: PLUGINS_PATH,
              label: translate("shell.navigation.plugins"),
            },
            ...(revising && baseName !== ""
              ? [{
                href: `${PLUGINS_PATH}/${installId}`,
                label: baseName,
              }]
              : []),
            { label: translate("settings.plugins.create.breadcrumb") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent
        data-page="plugin-authoring"
        data-testid="plugin-authoring"
      >
        {run !== undefined
          ? (
            <AuthoringResult
              run={run}
              before={before}
              onChangeRequest={backToForm}
              onTryAgain={() => {
                backToForm();
                if (checked.ok) author.mutate(checked.input);
              }}
              onRaiseLimit={raiseLimit}
            />
          )
          : author.isPending
          ? <BuildingStatus />
          : loading
          ? (
            <LoadingArea page>
              <UI.Skeleton shape="row" />
            </LoadingArea>
          )
          : revising && !revisable
          ? (
            <UI.Stack gap="standard">
              <UI.Heading level="page">
                {translate("shell.navigation.plugins")}
              </UI.Heading>
              <UI.ErrorState
                title={base === undefined
                  ? translate("settings.plugins.create.notFound")
                  : translate("settings.plugins.create.notYours")}
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() => void navigate({ to: PLUGINS_PATH })}
                  >
                    {translate("settings.plugins.create.back")}
                  </UI.Button>
                }
              />
            </UI.Stack>
          )
          : !mayAuthor
          ? (
            <UI.Stack gap="standard">
              <UI.Heading level="page">{title}</UI.Heading>
              <UI.InlineNotice tone="information">
                {translate("settings.plugins.create.forbidden")}
              </UI.InlineNotice>
            </UI.Stack>
          )
          : (
            <form noValidate onSubmit={submit} data-testid="authoring-form">
              <UI.Stack gap="standard">
                <UI.PageHeader
                  flush
                  title={title}
                  subtitle={translate("settings.plugins.create.intro")}
                  variant="titled"
                />
                {failure === null
                  ? null
                  : lost
                  ? (
                    <UI.InlineNotice tone="error" role="alert">
                      <UI.Text>
                        {translate("settings.plugins.create.lost")}
                      </UI.Text>
                      <UI.Button
                        variant="secondary"
                        onClick={() => void navigate({ to: PLUGINS_PATH })}
                      >
                        {translate("settings.plugins.create.lost.open")}
                      </UI.Button>
                    </UI.InlineNotice>
                  )
                  : (
                    <UI.InlineNotice tone="error" role="alert">
                      {isForbiddenFailure(failure)
                        ? translate("settings.plugins.create.forbidden")
                        : translate("settings.plugins.create.failed")}
                    </UI.InlineNotice>
                  )}
                {earlier.data === undefined ? null : (
                  <UI.Text variant="muted">
                    {translate("settings.plugins.create.earlier", {
                      request: earlier.data.request,
                    })}
                  </UI.Text>
                )}
                <UI.Field
                  error={errors.request === undefined
                    ? undefined
                    : translate("settings.plugins.create.request.empty")}
                  htmlFor="authoring-request"
                  label={translate("settings.plugins.create.request.label")}
                  state={errors.request === undefined ? "default" : "invalid"}
                  variant="textarea"
                >
                  <textarea
                    aria-invalid={errors.request === undefined
                      ? undefined
                      : true}
                    id="authoring-request"
                    name="request"
                    onChange={(event) => setRequest(event.target.value)}
                    value={request}
                  />
                </UI.Field>
                <UI.Inline
                  gap="compact"
                  role="group"
                  aria-label={translate(
                    "settings.plugins.create.request.exampleLabel",
                  )}
                >
                  {exampleKeys.map((key) => (
                    <UI.Button
                      key={key}
                      variant="outline"
                      onClick={() => setRequest(translate(key))}
                    >
                      {translate(key)}
                    </UI.Button>
                  ))}
                </UI.Inline>
                <fieldset
                  aria-describedby="authoring-may-hint"
                  data-group="plain"
                  data-testid="authoring-capabilities"
                  ref={checklist}
                >
                  <UI.Stack gap="compact">
                    <UI.Heading level="section" rank={2}>
                      {translate("settings.plugins.create.may.label")}
                    </UI.Heading>
                    <UI.Text variant="muted" id="authoring-may-hint">
                      {translate("settings.plugins.create.may.hint")}
                    </UI.Text>
                    {PLUGIN_CAPABILITIES.map((capability) => (
                      <UI.Checkbox
                        key={capability}
                        checked={ticked.includes(capability)}
                        onChange={(event) =>
                          toggle(capability, event.target.checked)}
                      >
                        <span>
                          {translate(
                            `settings.plugins.permission.${capability}`,
                          )}
                          {added.includes(capability)
                            ? (
                              <>
                                {" "}
                                <UI.Badge tone="information">
                                  {translate("settings.plugins.create.may.new")}
                                </UI.Badge>
                              </>
                            )
                            : null}
                        </span>
                      </UI.Checkbox>
                    ))}
                    {errors.capabilities === undefined
                      ? null
                      : (
                        <UI.Text variant="error" role="alert">
                          {translate("settings.plugins.create.may.none")}
                        </UI.Text>
                      )}
                  </UI.Stack>
                </fieldset>
                <UI.Field
                  error={errors.budget === undefined
                    ? undefined
                    : translate("settings.plugins.create.budget.invalid")}
                  hint={translate("settings.plugins.create.budget.hint")}
                  htmlFor="authoring-budget"
                  label={translate("settings.plugins.create.budget.label")}
                  state={errors.budget === undefined ? "default" : "invalid"}
                  width="short"
                >
                  <UI.TextInput
                    autoComplete="off"
                    id="authoring-budget"
                    inputMode="decimal"
                    invalid={errors.budget !== undefined}
                    name="budget"
                    onChange={setBudget}
                    type="text"
                    value={budget}
                  />
                </UI.Field>
                <UI.Disclosure
                  summary={translate("settings.plugins.create.more")}
                >
                  <UI.Stack gap="compact">
                    <UI.Text variant="caption">
                      {translate("settings.plugins.create.tries.label")}
                    </UI.Text>
                    <UI.SegmentedControl
                      aria-label={translate(
                        "settings.plugins.create.tries.label",
                      )}
                      name="authoring-tries"
                      onChange={(value) => setTries(Number(value))}
                      options={TRY_CHOICES.map((choice) => ({
                        label: String(choice),
                        value: String(choice),
                      }))}
                      value={String(tries)}
                      variant="inline"
                    />
                    <UI.Text variant="muted">
                      {translate("settings.plugins.create.tries.hint")}
                    </UI.Text>
                  </UI.Stack>
                </UI.Disclosure>
                <UI.Inline data-form-actions="" gap="compact">
                  <UI.Button type="submit">
                    {translate("settings.plugins.create.build")}
                  </UI.Button>
                </UI.Inline>
              </UI.Stack>
            </form>
          )}
      </UI.SettingsContent>
    </>
  );
}
