import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as UI from "@bakery/ui";
import type { PluginAuthoringRunResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  pluginInstallsQueryOptions,
  pluginPackagesQueryOptions,
  pluginVersionsQueryOptions,
} from "../../api/query.ts";
import {
  authoringOutcome,
  lastCheckProblems,
  newPermissions,
  passedTry,
  plainProblem,
} from "../../app/plugin-authoring.ts";
import { capabilitiesOf, type PluginCapability } from "../../app/plugins.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import {
  CapabilityList,
  RemoveDialog,
  useCapabilityWords,
} from "./PluginDialogs.tsx";
import {
  type ChangeFailure,
  changeFailureOf,
  usePluginChanges,
} from "./use-plugin-changes.ts";

const PLUGINS_PATH = "/settings/organization/plugins";

type Props = {
  readonly run: PluginAuthoringRunResponse;
  readonly before: readonly PluginCapability[];
  readonly onChangeRequest: () => void;
  readonly onTryAgain: () => void;
  readonly onRaiseLimit: () => void;
};

export function AuthoringResult(
  { run, before, onChangeRequest, onTryAgain, onRaiseLimit }: Props,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { locale, translate } = useI18n();
  const words = useCapabilityWords();
  const offline = useOffline();
  const changes = usePluginChanges();
  const [turnedOn, setTurnedOn] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [failure, setFailure] = useState<ChangeFailure | null>(null);
  const outcome = authoringOutcome(run);
  const packageId = run.pluginPackageId ?? "";
  const packages = useQuery(pluginPackagesQueryOptions(api, scope));
  const installs = useQuery(pluginInstallsQueryOptions(api, scope));
  const versions = useQuery({
    ...pluginVersionsQueryOptions(api, scope, packageId),
    enabled: packageId !== "" && Boolean(scope.organizationId),
  });
  const install = installs.data?.items.find((item) =>
    item.id === run.pluginInstallId
  );
  const version = versions.data?.items.find((item) =>
    item.id === run.pluginVersionId
  );
  const name = packages.data?.items.find((item) => item.id === packageId)
    ?.displayName ?? translate("settings.plugins.create.result.nameFallback");
  const capabilities = version === undefined ? [] : capabilitiesOf(version);
  const money = (amount: string) =>
    new Intl.NumberFormat(locale, { style: "currency", currency: "USD" })
      .format(Number(amount));
  const tries = passedTry(run);
  const problems = lastCheckProblems(run);
  const revision = run.basePluginInstallId !== null;
  const startedOn = outcome === "ready" && install?.status === "enabled" &&
    !turnedOn;
  const added = newPermissions(before, capabilities);

  useEffect(() => {
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>("[data-testid=authoring-result] h1")
    );
  }, [outcome]);

  const change = async (
    status: "enabled" | "disabled" | "uninstalled",
    done: () => void,
  ) => {
    if (install === undefined) return;
    setFailure(null);
    try {
      await changes.update.mutateAsync({
        id: install.id,
        version: install.version,
        change: { status },
      });
      done();
    } catch (error) {
      setFailure(changeFailureOf(error));
    }
  };
  const openPlugin = () =>
    void navigate({
      to: "/settings/organization/plugins/$installId",
      params: { installId: run.pluginInstallId ?? "" },
    });
  const askForChanges = () =>
    void navigate({
      to: "/settings/organization/plugins/$installId/change",
      params: { installId: run.pluginInstallId ?? "" },
    });

  const title = (text: string) => (
    <UI.Heading level="page" tabIndex={-1}>{text}</UI.Heading>
  );

  if (outcome === "unchanged") {
    return (
      <UI.Stack gap="standard" role="status" data-testid="authoring-result">
        {title(translate("settings.plugins.create.result.unchanged"))}
        <UI.Inline data-form-actions="" gap="compact">
          <UI.Button onClick={askForChanges}>
            {translate("settings.plugins.create.askForChanges")}
          </UI.Button>
        </UI.Inline>
      </UI.Stack>
    );
  }

  if (outcome !== "ready" && outcome !== "updated") {
    const headline = outcome === "budget"
      ? translate("settings.plugins.create.result.budget", {
        limit: money(run.budgetUsd),
      })
      : outcome === "interrupted"
      ? translate("settings.plugins.create.result.interrupted")
      : translate("settings.plugins.create.result.blocked", {
        tries: run.maxAttempts,
      });
    return (
      <UI.Stack gap="standard" role="alert" data-testid="authoring-result">
        {title(headline)}
        {outcome === "rolledBack"
          ? (
            <UI.Text>
              {translate("settings.plugins.create.result.rolledBack")}
            </UI.Text>
          )
          : null}
        {revision && outcome !== "interrupted" && outcome !== "budget"
          ? (
            <UI.Text variant="muted">
              {translate("settings.plugins.create.result.blockedRevision")}
            </UI.Text>
          )
          : null}
        {problems.length === 0 || outcome === "budget" ||
            outcome === "interrupted"
          ? null
          : (
            <UI.Stack gap="tight">
              <UI.Text variant="caption">
                {translate("settings.plugins.create.result.problems")}
              </UI.Text>
              <UI.Stack gap="tight" role="list">
                {problems.map((problem) => (
                  <div key={problem} role="listitem">
                    <UI.Text>
                      {plainProblem(
                        problem,
                        (capability) =>
                          translate(
                            `settings.plugins.permission.${capability}`,
                          ),
                      )}
                    </UI.Text>
                  </div>
                ))}
              </UI.Stack>
            </UI.Stack>
          )}
        <UI.Inline data-form-actions="" gap="compact">
          {outcome === "budget"
            ? (
              <>
                <UI.Button onClick={onRaiseLimit}>
                  {translate("settings.plugins.create.raiseLimit")}
                </UI.Button>
                <UI.Button variant="secondary" onClick={onChangeRequest}>
                  {translate("settings.plugins.create.changeRequest")}
                </UI.Button>
              </>
            )
            : outcome === "interrupted"
            ? (
              <UI.Button onClick={onTryAgain}>
                {translate("settings.plugins.create.tryAgain")}
              </UI.Button>
            )
            : (
              <>
                <UI.Button variant="secondary" onClick={onChangeRequest}>
                  {translate("settings.plugins.create.changeRequest")}
                </UI.Button>
                <UI.Button onClick={onTryAgain}>
                  {translate("settings.plugins.create.tryAgain")}
                </UI.Button>
              </>
            )}
        </UI.Inline>
      </UI.Stack>
    );
  }

  const on = startedOn || turnedOn;
  const headline = outcome === "updated"
    ? translate("settings.plugins.create.result.updated", { name })
    : on
    ? translate("settings.plugins.create.result.onHeading", { name })
    : translate("settings.plugins.create.result.ready", { name });
  const body = outcome === "updated"
    ? translate("settings.plugins.create.result.updatedBody")
    : turnedOn
    ? translate("settings.plugins.create.result.turnedOnBody")
    : startedOn
    ? translate("settings.plugins.create.result.onBody")
    : translate("settings.plugins.create.result.readyBody");

  return (
    <UI.Stack gap="standard" data-testid="authoring-result">
      <UI.Stack gap="tight" role="status">
        {title(headline)}
        <UI.Text>{body}</UI.Text>
        {outcome === "updated" && added.length > 0
          ? (
            <UI.Text>
              {translate("settings.plugins.create.result.updatedAlso", {
                permissions: words.list(added),
              })}
            </UI.Text>
          )
          : null}
      </UI.Stack>
      <UI.Stack gap="tight">
        <UI.Heading level="section">
          {translate("settings.plugins.create.result.may")}
        </UI.Heading>
        {offline && packageId !== "" && versions.isPending
          ? <OfflineRead />
          : (
            <CapabilityList
              capabilities={capabilities}
              label={translate("settings.plugins.create.result.may")}
            />
          )}
        <UI.Text variant="muted">
          {translate("settings.plugins.create.result.checks", {
            tried: tries.tried,
            of: tries.of,
          })}
        </UI.Text>
        <UI.Text variant="muted">
          {translate("settings.plugins.create.result.cost", {
            cost: money(run.spentUsd),
          })}
        </UI.Text>
      </UI.Stack>
      {failure === null || removing
        ? null
        : (
          <UI.InlineNotice tone="error" role="alert">
            {translate("settings.plugins.create.result.changeFailed", {
              what: translate(
                startedOn
                  ? "settings.plugins.turnOff.action"
                  : "settings.plugins.action.turnOn",
              ),
            })}
          </UI.InlineNotice>
        )}
      <UI.Inline data-form-actions="" gap="compact">
        {outcome === "updated"
          ? (
            <>
              <UI.Button variant="secondary" onClick={askForChanges}>
                {translate("settings.plugins.create.askForChanges")}
              </UI.Button>
              <UI.Button onClick={openPlugin}>
                {translate("settings.plugins.create.openPlugin")}
              </UI.Button>
            </>
          )
          : (
            <>
              {turnedOn
                ? (
                  <UI.Button onClick={openPlugin}>
                    {translate("settings.plugins.create.openPlugin")}
                  </UI.Button>
                )
                : startedOn
                ? (
                  <UI.Button
                    disabled={install === undefined || changes.pending}
                    onClick={() => void change("disabled", () => undefined)}
                  >
                    {translate("settings.plugins.turnOff.action")}
                  </UI.Button>
                )
                : (
                  <UI.Button
                    disabled={install === undefined || changes.pending}
                    onClick={() =>
                      void change("enabled", () => setTurnedOn(true))}
                  >
                    {translate("settings.plugins.action.turnOn")}
                  </UI.Button>
                )}
              <UI.Button variant="secondary" onClick={askForChanges}>
                {translate("settings.plugins.create.askForChanges")}
              </UI.Button>
              <UI.Button
                variant="secondary"
                disabled={install === undefined}
                onClick={() => {
                  setFailure(null);
                  setRemoving(true);
                }}
              >
                {translate("settings.plugins.remove.action")}
              </UI.Button>
            </>
          )}
      </UI.Inline>
      {removing
        ? (
          <RemoveDialog
            name={name}
            who={translate("settings.plugins.remove.whoYou")}
            pending={changes.update.isPending}
            failure={failure}
            onCancel={() => {
              setFailure(null);
              setRemoving(false);
            }}
            onConfirm={() =>
              void change("uninstalled", () => {
                setRemoving(false);
                void navigate({ to: PLUGINS_PATH });
              })}
          />
        )
        : null}
    </UI.Stack>
  );
}
