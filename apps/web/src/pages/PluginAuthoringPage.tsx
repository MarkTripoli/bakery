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
import { useShellViewport } from "../app/responsive.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { LoadingRows } from "../shell/loading-rows.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { AuthoringResult } from "./plugins/AuthoringResult.tsx";
import { usePermissionPhrases } from "./plugins/use-permission-phrases.ts";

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
    <UI.Panel data-testid="authoring-building">
      <UI.Stack gap="standard">
        <div ref={status} role="status" tabIndex={-1}>
          <UI.Stack gap="tight">
            <UI.Inline gap="compact" data-layout="spinner-line">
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
        <UI.Text variant="hint">
          {translate("settings.plugins.create.building.keepOpen")}
        </UI.Text>
      </UI.Stack>
    </UI.Panel>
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
  const phrases = usePermissionPhrases();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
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
  const unknownTitle = translate("settings.plugins.create.changeTitleUnknown");
  const backPath = revising && baseName !== ""
    ? `${PLUGINS_PATH}/${installId}`
    : PLUGINS_PATH;
  const leave = () => void navigate({ to: backPath });
  const hint = !revising
    ? translate("settings.plugins.create.hint.new")
    : added.length > 0
    ? translate("settings.plugins.create.hint.revisionAdds", {
      permissions: phrases(added),
    })
    : translate("settings.plugins.create.hint.revision");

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
        back={phone
          ? (
            <UI.Link
              href={backPath}
              variant="back"
              onClick={(event) => {
                event.preventDefault();
                leave();
              }}
            >
              {revising && baseName !== ""
                ? baseName
                : translate("shell.navigation.plugins")}
            </UI.Link>
          )
          : undefined}
        data-page="plugin-authoring"
        data-testid="plugin-authoring"
      >
        {run !== undefined
          ? (
            <AuthoringResult
              run={run}
              before={before}
              pageTitle={title}
              onChangeRequest={backToForm}
              onTryAgain={() => {
                backToForm();
                if (checked.ok) author.mutate(checked.input);
              }}
              onRaiseLimit={raiseLimit}
            />
          )
          : author.isPending
          ? (
            <>
              <UI.PageHeader
                flush
                title={title}
                variant="list"
              />
              <BuildingStatus />
            </>
          )
          : loading
          ? (
            <>
              <UI.PageHeader
                flush
                subtitle={<UI.Skeleton shape="text" />}
                title={baseName === "" ? unknownTitle : title}
                variant="list"
              />
              <LoadingArea page>
                <UI.Panel>
                  <LoadingRows
                    label={translate("settings.plugins.create.loading")}
                    rows={3}
                  />
                </UI.Panel>
              </LoadingArea>
            </>
          )
          : revising && !revisable
          ? (
            <>
              <UI.PageHeader
                flush
                title={baseName === "" ? unknownTitle : title}
                variant="list"
              />
              <UI.Panel data-testid="authoring-not-available">
                <UI.ErrorState
                  layout="centered"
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
              </UI.Panel>
            </>
          )
          : !mayAuthor
          ? (
            <>
              <UI.PageHeader flush title={title} variant="list" />
              <UI.Panel data-testid="authoring-forbidden">
                <UI.EmptyState
                  action={
                    <UI.Button
                      variant="secondary"
                      onClick={() => void navigate({ to: PLUGINS_PATH })}
                    >
                      {translate("settings.plugins.create.back")}
                    </UI.Button>
                  }
                  description={translate(
                    "settings.plugins.create.forbidden.next",
                  )}
                  layout="centered"
                  title={translate("settings.plugins.create.forbidden.title")}
                />
              </UI.Panel>
            </>
          )
          : (
            <form noValidate onSubmit={submit} data-testid="authoring-form">
              <UI.Stack gap="standard">
                <UI.PageHeader
                  description={translate("settings.plugins.create.intro")}
                  flush
                  title={title}
                  variant="list"
                />
                {failure === null ? null : lost
                  ? (
                    <UI.AlertBanner
                      tone="error"
                      actionLayout="stretch"
                      action={
                        <UI.Button
                          variant="secondary"
                          onClick={() => void navigate({ to: PLUGINS_PATH })}
                        >
                          {translate("settings.plugins.create.lost.open")}
                        </UI.Button>
                      }
                    >
                      {translate("settings.plugins.create.lost")}
                    </UI.AlertBanner>
                  )
                  : (
                    <UI.AlertBanner tone="error">
                      {isForbiddenFailure(failure)
                        ? translate("settings.plugins.create.forbidden")
                        : translate("settings.plugins.create.failed")}
                    </UI.AlertBanner>
                  )}
                <UI.Panel data-testid="authoring-request-panel">
                  <UI.PanelHead
                    title={translate("settings.plugins.create.panel.request")}
                  />
                  <UI.Stack gap="standard">
                    {earlier.data === undefined
                      ? null
                      : (
                        <UI.Text variant="hint">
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
                      state={errors.request === undefined
                        ? "default"
                        : "invalid"}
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
                    <UI.Stack gap="tight">
                      <UI.Text variant="hint">
                        {translate(
                          "settings.plugins.create.request.exampleLabel",
                        )}
                      </UI.Text>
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
                            variant="secondary"
                            onClick={() => setRequest(translate(key))}
                          >
                            {translate(key)}
                          </UI.Button>
                        ))}
                      </UI.Inline>
                    </UI.Stack>
                  </UI.Stack>
                </UI.Panel>
                <UI.Panel data-testid="authoring-may-panel">
                  <UI.PanelHead
                    title={translate("settings.plugins.create.may.label")}
                  />
                  <fieldset
                    aria-describedby="authoring-may-hint"
                    aria-label={translate("settings.plugins.create.may.label")}
                    data-group="plain"
                    data-testid="authoring-capabilities"
                    ref={checklist}
                  >
                    <UI.Stack gap="compact">
                      <UI.Text variant="hintInk" id="authoring-may-hint">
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
                                    {translate(
                                      "settings.plugins.create.may.new",
                                    )}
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
                </UI.Panel>
                <UI.Panel data-testid="authoring-limits-panel">
                  <UI.PanelHead
                    title={translate("settings.plugins.create.panel.limits")}
                  />
                  <UI.Stack gap="standard">
                    <UI.Field
                      error={errors.budget === undefined
                        ? undefined
                        : translate("settings.plugins.create.budget.invalid")}
                      hint={translate("settings.plugins.create.budget.hint")}
                      htmlFor="authoring-budget"
                      label={translate("settings.plugins.create.budget.label")}
                      state={errors.budget === undefined
                        ? "default"
                        : "invalid"}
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
                  </UI.Stack>
                </UI.Panel>
                <UI.Text variant="hint">{hint}</UI.Text>
                <UI.Inline data-form-actions="" variant="end">
                  <UI.Button type="button" variant="secondary" onClick={leave}>
                    {translate("core.actions.cancel")}
                  </UI.Button>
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
