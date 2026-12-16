import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fieldDescription, FormField } from "@/components/form-field";
import { NothingHereState } from "@/components/states";
import { SkillCrumbs } from "@/components/skills/skill-layout";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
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
    <Panel data-testid="authoring-building">
      <div className="flex min-w-0 flex-col gap-4">
        <div ref={status} role="status" tabIndex={-1}>
          <div className="flex min-w-0 flex-col gap-1">
            <div
              className="flex flex-wrap items-center gap-2"
              data-line="status"
            >
              <LoaderCircleIcon
                aria-hidden="true"
                data-slot="spinner"
                className="size-4 animate-spin"
              />
              <p className="text-sm">
                {translate("settings.plugins.create.building.status")}
              </p>
            </div>
            <p className="text-sm text-muted-foreground">
              {translate("settings.plugins.create.building.elapsed", {
                minutes: Math.floor(seconds / 60),
              })}
            </p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {translate("settings.plugins.create.building.keepOpen")}
        </p>
      </div>
    </Panel>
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

  const requestError = errors.request === undefined
    ? undefined
    : translate("settings.plugins.create.request.empty");
  const budgetError = errors.budget === undefined
    ? undefined
    : translate("settings.plugins.create.budget.invalid");
  const budgetHint = translate("settings.plugins.create.budget.hint");

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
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
      <PageFrame
        data-page="plugin-authoring"
        data-testid="plugin-authoring"
      >
        {phone
          ? (
            <a
              className="text-sm font-medium text-foreground underline underline-offset-4 hover:no-underline pointer-coarse:py-3"
              href={backPath}
              onClick={(event) => {
                event.preventDefault();
                leave();
              }}
            >
              {revising && baseName !== ""
                ? baseName
                : translate("shell.navigation.plugins")}
            </a>
          )
          : null}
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
              <PageTitle title={title} />
              <BuildingStatus />
            </>
          )
          : loading
          ? (
            <>
              <PageTitle
                subtitle={<Skeleton className="h-4 w-48" />}
                title={baseName === "" ? unknownTitle : title}
              />
              <LoadingArea page>
                <Panel>
                  <LoadingRows
                    label={translate("settings.plugins.create.loading")}
                    rows={3}
                  />
                </Panel>
              </LoadingArea>
            </>
          )
          : revising && !revisable
          ? (
            <>
              <PageTitle title={baseName === "" ? unknownTitle : title} />
              <Panel data-testid="authoring-not-available">
                <LoadFailedState
                  title={base === undefined
                    ? translate("settings.plugins.create.notFound")
                    : translate("settings.plugins.create.notYours")}
                  action={
                    <LoadFailedAction
                      onClick={() => void navigate({ to: PLUGINS_PATH })}
                    >
                      {translate("settings.plugins.create.back")}
                    </LoadFailedAction>
                  }
                />
              </Panel>
            </>
          )
          : !mayAuthor
          ? (
            <>
              <PageTitle title={title} />
              <Panel data-testid="authoring-forbidden">
                <NothingHereState
                  action={{
                    label: translate("settings.plugins.create.back"),
                    onClick: () => void navigate({ to: PLUGINS_PATH }),
                  }}
                  description={translate(
                    "settings.plugins.create.forbidden.next",
                  )}
                  size="panel"
                  title={translate("settings.plugins.create.forbidden.title")}
                />
              </Panel>
            </>
          )
          : (
            <form noValidate onSubmit={submit} data-testid="authoring-form">
              <div className="flex min-w-0 flex-col gap-4">
                <PageTitle
                  subtitle={translate("settings.plugins.create.intro")}
                  title={title}
                />
                {failure === null ? null : lost
                  ? (
                    <Notice
                      tone="error"
                      action={
                        <Button
                          className="pointer-coarse:h-11"
                          type="button"
                          variant="outline"
                          onClick={() => void navigate({ to: PLUGINS_PATH })}
                        >
                          {translate("settings.plugins.create.lost.open")}
                        </Button>
                      }
                    >
                      {translate("settings.plugins.create.lost")}
                    </Notice>
                  )
                  : (
                    <Notice tone="error">
                      {isForbiddenFailure(failure)
                        ? translate("settings.plugins.create.forbidden")
                        : translate("settings.plugins.create.failed")}
                    </Notice>
                  )}
                <Panel
                  data-testid="authoring-request-panel"
                  title={translate("settings.plugins.create.panel.request")}
                >
                  {earlier.data === undefined
                    ? null
                    : (
                      <p className="text-xs text-muted-foreground">
                        {translate("settings.plugins.create.earlier", {
                          request: earlier.data.request,
                        })}
                      </p>
                    )}
                  <FormField
                    error={requestError}
                    htmlFor="authoring-request"
                    label={translate("settings.plugins.create.request.label")}
                  >
                    <Textarea
                      aria-describedby={fieldDescription(
                        "authoring-request",
                        requestError,
                        undefined,
                      )}
                      aria-invalid={errors.request === undefined
                        ? undefined
                        : true}
                      id="authoring-request"
                      name="request"
                      onChange={(event) => setRequest(event.target.value)}
                      value={request}
                    />
                  </FormField>
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="text-xs text-muted-foreground">
                      {translate(
                        "settings.plugins.create.request.exampleLabel",
                      )}
                    </p>
                    <div
                      className="flex flex-wrap items-center gap-2"
                      role="group"
                      aria-label={translate(
                        "settings.plugins.create.request.exampleLabel",
                      )}
                    >
                      {exampleKeys.map((key) => (
                        <Button
                          key={key}
                          className="h-auto min-h-8 whitespace-normal text-left pointer-coarse:min-h-11"
                          type="button"
                          variant="outline"
                          onClick={() => setRequest(translate(key))}
                        >
                          {translate(key)}
                        </Button>
                      ))}
                    </div>
                  </div>
                </Panel>
                <Panel
                  data-testid="authoring-may-panel"
                  title={translate("settings.plugins.create.may.label")}
                >
                  <fieldset
                    aria-describedby="authoring-may-hint"
                    aria-label={translate("settings.plugins.create.may.label")}
                    className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
                    data-group="plain"
                    data-testid="authoring-capabilities"
                    ref={checklist}
                  >
                    <p
                      className="text-xs text-muted-foreground"
                      id="authoring-may-hint"
                    >
                      {translate("settings.plugins.create.may.hint")}
                    </p>
                    {PLUGIN_CAPABILITIES.map((capability) => (
                      <label
                        key={capability}
                        className="flex items-center gap-3 text-sm pointer-coarse:min-h-11"
                      >
                        <Checkbox
                          checked={ticked.includes(capability)}
                          onCheckedChange={(next) =>
                            toggle(capability, next === true)}
                        />
                        <span>
                          {translate(
                            `settings.plugins.permission.${capability}`,
                          )}
                          {added.includes(capability)
                            ? (
                              <>
                                {" "}
                                <Badge variant="secondary">
                                  {translate(
                                    "settings.plugins.create.may.new",
                                  )}
                                </Badge>
                              </>
                            )
                            : null}
                        </span>
                      </label>
                    ))}
                    {errors.capabilities === undefined
                      ? null
                      : (
                        <p className="text-sm text-destructive" role="alert">
                          {translate("settings.plugins.create.may.none")}
                        </p>
                      )}
                  </fieldset>
                </Panel>
                <Panel
                  data-testid="authoring-limits-panel"
                  title={translate("settings.plugins.create.panel.limits")}
                >
                  <FormField
                    error={budgetError}
                    hint={budgetHint}
                    htmlFor="authoring-budget"
                    label={translate("settings.plugins.create.budget.label")}
                  >
                    <Input
                      aria-describedby={fieldDescription(
                        "authoring-budget",
                        budgetError,
                        budgetHint,
                      )}
                      aria-invalid={errors.budget !== undefined || undefined}
                      autoComplete="off"
                      className="pointer-coarse:h-11"
                      id="authoring-budget"
                      inputMode="decimal"
                      name="budget"
                      onChange={(event) => setBudget(event.target.value)}
                      type="text"
                      value={budget}
                    />
                  </FormField>
                  <Collapsible className="flex min-w-0 flex-col gap-3">
                    <CollapsibleTrigger asChild>
                      <Button
                        className="w-fit pointer-coarse:h-11"
                        type="button"
                        variant="ghost"
                      >
                        {translate("settings.plugins.create.more")}
                      </Button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="flex min-w-0 flex-col gap-2">
                      <p className="text-xs text-muted-foreground">
                        {translate("settings.plugins.create.tries.label")}
                      </p>
                      <ToggleGroup
                        aria-label={translate(
                          "settings.plugins.create.tries.label",
                        )}
                        onValueChange={(value) => {
                          if (value !== "") setTries(Number(value));
                        }}
                        type="single"
                        value={String(tries)}
                        variant="outline"
                      >
                        {TRY_CHOICES.map((choice) => (
                          <ToggleGroupItem
                            key={choice}
                            className="pointer-coarse:h-11"
                            value={String(choice)}
                          >
                            {String(choice)}
                          </ToggleGroupItem>
                        ))}
                      </ToggleGroup>
                      <p className="text-sm text-muted-foreground">
                        {translate("settings.plugins.create.tries.hint")}
                      </p>
                    </CollapsibleContent>
                  </Collapsible>
                </Panel>
                <p className="text-xs text-muted-foreground">{hint}</p>
                <div
                  className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-end"
                  data-form-actions=""
                >
                  <Button
                    className="pointer-coarse:h-11"
                    type="button"
                    variant="outline"
                    onClick={leave}
                  >
                    {translate("core.actions.cancel")}
                  </Button>
                  <Button className="pointer-coarse:h-11" type="submit">
                    {translate("settings.plugins.create.build")}
                  </Button>
                </div>
              </div>
            </form>
          )}
      </PageFrame>
    </>
  );
}
