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
import { CapabilityList, RemoveDialog } from "./PluginDialogs.tsx";
import { usePermissionPhrases } from "./use-permission-phrases.ts";
import {
  type ChangeFailure,
  changeFailureOf,
  usePluginChanges,
} from "./use-plugin-changes.ts";

const PLUGINS_PATH = "/settings/organization/plugins";

type Props = {
  readonly run: PluginAuthoringRunResponse;
  readonly before: readonly PluginCapability[];
  readonly pageTitle: string;
  readonly onChangeRequest: () => void;
  readonly onTryAgain: () => void;
  readonly onRaiseLimit: () => void;
};

export function AuthoringResult(
  { run, before, pageTitle, onChangeRequest, onTryAgain, onRaiseLimit }: Props,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { locale, translate } = useI18n();
  const phrases = usePermissionPhrases();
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
      document.querySelector<HTMLElement>(
        "[data-testid=authoring-result] h1, [data-testid=authoring-result][role=alert], [data-testid=authoring-result][role=status]",
      )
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

  if (outcome === "unchanged") {
    return (
      <>
        <UI.PageHeader flush title={pageTitle} variant="list" />
        <UI.AlertBanner
          tone="information"
          data-testid="authoring-result"
          tabIndex={-1}
          actionLayout="stretch"
          action={
            <UI.Button onClick={askForChanges}>
              {translate("settings.plugins.create.askForChanges")}
            </UI.Button>
          }
        >
          <UI.Text variant="strong">
            {translate("settings.plugins.create.result.unchanged")}
          </UI.Text>
        </UI.AlertBanner>
      </>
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
    const showProblems = problems.length > 0 && outcome !== "budget" &&
      outcome !== "interrupted";
    return (
      <>
        <UI.PageHeader flush title={pageTitle} variant="list" />
        <UI.AlertBanner
          tone={outcome === "blocked" || outcome === "rolledBack"
            ? "error"
            : "warning"}
          role="alert"
          data-testid="authoring-result"
          tabIndex={-1}
          actionLayout="stretch"
          action={
            <UI.Inline gap="compact">
              {outcome === "budget"
                ? (
                  <>
                    <UI.Button variant="secondary" onClick={onChangeRequest}>
                      {translate("settings.plugins.create.changeRequest")}
                    </UI.Button>
                    <UI.Button onClick={onRaiseLimit}>
                      {translate("settings.plugins.create.raiseLimit")}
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
          }
        >
          <UI.Stack gap="tight">
            <UI.Text variant="strong">{headline}</UI.Text>
            {outcome === "rolledBack"
              ? (
                <UI.Text>
                  {translate("settings.plugins.create.result.rolledBack")}
                </UI.Text>
              )
              : null}
            {revision && outcome !== "interrupted" && outcome !== "budget"
              ? (
                <UI.Text>
                  {translate("settings.plugins.create.result.blockedRevision")}
                </UI.Text>
              )
              : null}
          </UI.Stack>
        </UI.AlertBanner>
        {showProblems
          ? (
            <UI.Panel data-testid="authoring-problems">
              <UI.PanelHead
                title={translate("settings.plugins.create.result.problems")}
              />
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
            </UI.Panel>
          )
          : null}
      </>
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
  const waiting = install === undefined && outcome === "ready";

  return (
    <UI.Stack gap="standard" data-testid="authoring-result">
      <div role="status">
        <UI.PageHeader
          actions={
            <UI.Inline gap="compact">
              {outcome === "updated" || turnedOn
                ? (
                  <UI.Button onClick={openPlugin}>
                    {translate("settings.plugins.create.openPlugin")}
                  </UI.Button>
                )
                : startedOn
                ? (
                  <UI.Button
                    variant="secondary"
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
            </UI.Inline>
          }
          description={body}
          flush
          heroActions
          title={headline}
          variant="list"
        />
      </div>
      {waiting
        ? (
          <UI.Text variant="hint">
            {translate("settings.plugins.create.result.waiting")}
          </UI.Text>
        )
        : null}
      {failure === null || removing ? null : (
        <UI.AlertBanner tone="error">
          {translate(
            startedOn
              ? "settings.plugins.create.result.turnOffFailed"
              : "settings.plugins.create.result.turnOnFailed",
          )}
        </UI.AlertBanner>
      )}
      <UI.Panel data-testid="authoring-may">
        <UI.PanelHead
          title={translate("settings.plugins.create.result.may")}
        />
        {outcome === "updated" && added.length > 0
          ? (
            <UI.Text>
              {translate("settings.plugins.create.result.updatedAlso", {
                permissions: phrases(added),
              })}
            </UI.Text>
          )
          : null}
        {offline && packageId !== "" && versions.isPending
          ? <OfflineRead />
          : (
            <CapabilityList
              capabilities={capabilities}
              label={translate("settings.plugins.create.result.may")}
            />
          )}
      </UI.Panel>
      <UI.Panel data-testid="authoring-facts">
        <UI.PanelHead
          title={translate("settings.plugins.create.result.facts")}
        />
        <UI.DescriptionList>
          <UI.DetailRow
            labelWidth="wide"
            stackOnPhone
            label={translate("settings.plugins.create.result.checksLabel")}
          >
            {translate("settings.plugins.create.result.checksValue", {
              tried: tries.tried,
              of: tries.of,
            })}
          </UI.DetailRow>
          <UI.DetailRow
            labelWidth="wide"
            stackOnPhone
            label={translate("settings.plugins.create.result.costLabel")}
          >
            {money(run.spentUsd)}
          </UI.DetailRow>
        </UI.DescriptionList>
      </UI.Panel>
      {outcome === "ready"
        ? (
          <UI.Panel data-testid="authoring-remove">
            <UI.PanelHead
              title={translate("settings.plugins.page.removeHeading")}
            />
            <UI.Text variant="hintInk">
              {translate("settings.plugins.remove.help", {
                name,
                who: translate("settings.plugins.remove.whoYou"),
              })}
            </UI.Text>
            <UI.Inline gap="compact">
              <UI.Button
                variant="destructive"
                disabled={install === undefined}
                onClick={() => {
                  setFailure(null);
                  setRemoving(true);
                }}
              >
                {translate("settings.plugins.remove.panelAction")}
              </UI.Button>
            </UI.Inline>
          </UI.Panel>
        )
        : null}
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
