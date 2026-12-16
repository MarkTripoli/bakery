import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DetailItem,
  DetailList,
  Notice,
  PageTitle,
  Panel,
} from "@/components/page-layout";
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
        <PageTitle title={pageTitle} />
        <Notice
          tone="information"
          data-testid="authoring-result"
          tabIndex={-1}
          action={
            <Button className="pointer-coarse:h-11" onClick={askForChanges}>
              {translate("settings.plugins.create.askForChanges")}
            </Button>
          }
        >
          <p className="text-sm font-medium">
            {translate("settings.plugins.create.result.unchanged")}
          </p>
        </Notice>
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
        <PageTitle title={pageTitle} />
        <Notice
          tone={outcome === "blocked" || outcome === "rolledBack"
            ? "error"
            : "warning"}
          role="alert"
          data-testid="authoring-result"
          tabIndex={-1}
          action={outcome === "budget"
            ? (
              <>
                <Button
                  className="pointer-coarse:h-11"
                  variant="outline"
                  onClick={onChangeRequest}
                >
                  {translate("settings.plugins.create.changeRequest")}
                </Button>
                <Button className="pointer-coarse:h-11" onClick={onRaiseLimit}>
                  {translate("settings.plugins.create.raiseLimit")}
                </Button>
              </>
            )
            : outcome === "interrupted"
            ? (
              <Button className="pointer-coarse:h-11" onClick={onTryAgain}>
                {translate("settings.plugins.create.tryAgain")}
              </Button>
            )
            : (
              <>
                <Button
                  className="pointer-coarse:h-11"
                  variant="outline"
                  onClick={onChangeRequest}
                >
                  {translate("settings.plugins.create.changeRequest")}
                </Button>
                <Button className="pointer-coarse:h-11" onClick={onTryAgain}>
                  {translate("settings.plugins.create.tryAgain")}
                </Button>
              </>
            )}
        >
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-sm font-medium">{headline}</p>
            {outcome === "rolledBack"
              ? (
                <p className="text-sm">
                  {translate("settings.plugins.create.result.rolledBack")}
                </p>
              )
              : null}
            {revision && outcome !== "interrupted" && outcome !== "budget"
              ? (
                <p className="text-sm">
                  {translate("settings.plugins.create.result.blockedRevision")}
                </p>
              )
              : null}
          </div>
        </Notice>
        {showProblems
          ? (
            <Panel
              data-testid="authoring-problems"
              title={translate("settings.plugins.create.result.problems")}
            >
              <div className="flex min-w-0 flex-col gap-1" role="list">
                {problems.map((problem) => (
                  <div key={problem} role="listitem">
                    <p className="text-sm">
                      {plainProblem(
                        problem,
                        (capability) =>
                          translate(
                            `settings.plugins.permission.${capability}`,
                          ),
                      )}
                    </p>
                  </div>
                ))}
              </div>
            </Panel>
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
    <div
      className="flex min-w-0 flex-col gap-4"
      data-testid="authoring-result"
    >
      <div role="status">
        <PageTitle
          actions={
            <>
              {outcome === "updated" || turnedOn
                ? (
                  <Button className="pointer-coarse:h-11" onClick={openPlugin}>
                    {translate("settings.plugins.create.openPlugin")}
                  </Button>
                )
                : startedOn
                ? (
                  <Button
                    className="pointer-coarse:h-11"
                    variant="outline"
                    disabled={install === undefined || changes.pending}
                    onClick={() => void change("disabled", () => undefined)}
                  >
                    {translate("settings.plugins.turnOff.action")}
                  </Button>
                )
                : (
                  <Button
                    className="pointer-coarse:h-11"
                    disabled={install === undefined || changes.pending}
                    onClick={() =>
                      void change("enabled", () => setTurnedOn(true))}
                  >
                    {translate("settings.plugins.action.turnOn")}
                  </Button>
                )}
              <Button
                className="pointer-coarse:h-11"
                variant="outline"
                onClick={askForChanges}
              >
                {translate("settings.plugins.create.askForChanges")}
              </Button>
            </>
          }
          subtitle={body}
          title={headline}
        />
      </div>
      {waiting
        ? (
          <p className="text-xs text-muted-foreground">
            {translate("settings.plugins.create.result.waiting")}
          </p>
        )
        : null}
      {failure === null || removing ? null : (
        <Notice tone="error">
          {translate(
            startedOn
              ? "settings.plugins.create.result.turnOffFailed"
              : "settings.plugins.create.result.turnOnFailed",
          )}
        </Notice>
      )}
      <Panel
        data-testid="authoring-may"
        title={translate("settings.plugins.create.result.may")}
      >
        {outcome === "updated" && added.length > 0
          ? (
            <p className="text-sm">
              {translate("settings.plugins.create.result.updatedAlso", {
                permissions: phrases(added),
              })}
            </p>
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
      </Panel>
      <Panel
        data-testid="authoring-facts"
        title={translate("settings.plugins.create.result.facts")}
      >
        <DetailList>
          <DetailItem
            title={translate("settings.plugins.create.result.checksLabel")}
          >
            {translate("settings.plugins.create.result.checksValue", {
              tried: tries.tried,
              of: tries.of,
            })}
          </DetailItem>
          <DetailItem
            title={translate("settings.plugins.create.result.costLabel")}
          >
            {money(run.spentUsd)}
          </DetailItem>
        </DetailList>
      </Panel>
      {outcome === "ready"
        ? (
          <Panel
            data-testid="authoring-remove"
            title={translate("settings.plugins.page.removeHeading")}
          >
            <p className="text-xs text-muted-foreground">
              {translate("settings.plugins.remove.help", {
                name,
                who: translate("settings.plugins.remove.whoYou"),
              })}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                className="pointer-coarse:h-11"
                variant="destructive"
                disabled={install === undefined}
                onClick={() => {
                  setFailure(null);
                  setRemoving(true);
                }}
              >
                {translate("settings.plugins.remove.panelAction")}
              </Button>
            </div>
          </Panel>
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
    </div>
  );
}
