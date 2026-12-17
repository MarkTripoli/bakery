import { useId, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MessageKey } from "@bakery/i18n";
import { AuthPasswordField } from "@/components/auth/auth-controls";
import { FormField, fieldDescription } from "@/components/form-field";
import { LoadingButton } from "@/components/loading-button";
import {
  ConfirmDialog,
  Notice as NoticeBanner,
  PageCrumbs,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import {
  LoadFailedState,
  NoAccessState,
  NothingHereState,
} from "@/components/states";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { readSamlEntryPoint } from "../api/saml-metadata.ts";
import {
  SAML_METADATA_INVALID,
  ssoApi,
  type SsoOverview,
  type SsoProvider,
} from "../api/sso.ts";
import { useBakeryApi } from "../api/context.tsx";
import { organizationQueryOptions } from "../api/query.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import * as organizationSelection from "../app/organization-selection.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { DomainVerificationRecord } from "./DomainVerificationRecord.tsx";
import {
  type RemovalProblem,
  removalSituation,
  SsoRemoveDialog,
} from "./SsoRemoveDialog.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

type View =
  | { readonly kind: "list" }
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly provider: SsoProvider };

type Protocol = SsoProvider["protocol"];

const FORBIDDEN_CODES = new Set(["AUTH_FORBIDDEN", "RESOURCE_NOT_FOUND"]);
const DISCOVERY_FAILURE_PREFIX = "discovery_";
const LINK_PATTERN = /^https?:\/\/\S+$/i;

type Notice = {
  tone: "success" | "error" | "information";
  key: MessageKey;
  values?: Record<string, string>;
};

const ADD_PROVIDER_ID = "sso-add-provider";
const editButtonId = (providerId: string) => `sso-edit-${providerId}`;
const removeButtonId = (providerId: string) => `sso-remove-${providerId}`;

export function SsoPage() {
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const queryKey = protectedQueryKey(
    { ...scope, organizationId },
    "sso.overview",
    {},
  );
  const overview = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const result = await ssoApi.overview(organizationId ?? "", signal);
      if (!result.ok) throw result;
      return result.data;
    },
    enabled: organizationId !== null,
    retry: false,
  });
  const offline = useOffline();
  const failureCode = (overview.error as { code?: string } | null)?.code ?? "";
  const forbidden = overview.isError && FORBIDDEN_CODES.has(failureCode);
  const sessionRequired = overview.isError &&
    failureCode === "SESSION_REQUIRED";
  const data: SsoOverview | undefined = overview.isError
    ? undefined
    : overview.data;

  const api = useBakeryApi();
  const organization = useQuery(
    organizationQueryOptions(api, { ...scope, organizationId }),
  );
  const [confirmingRequire, setConfirmingRequire] = useState(false);
  const [removing, setRemoving] = useState<SsoProvider | null>(null);
  const [removeProblem, setRemoveProblem] = useState<RemovalProblem | null>(
    null,
  );
  const [view, setView] = useState<View>({ kind: "list" });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const run = async (id: string, work: () => Promise<void>) => {
    if (busy !== null) return;
    setBusy(id);
    try {
      await work();
    } finally {
      setBusy(null);
    }
  };
  const failure = (
    result: { status: number; code: string },
    fallback: MessageKey,
  ): Notice => ({
    tone: "error",
    key: result.code === "SESSION_REQUIRED"
      ? "settings.sso.sessionRequired"
      : result.code === SAML_METADATA_INVALID
      ? "settings.sso.dialog.metadataInvalid"
      : fallback,
  });
  const pendingProviders = (data?.providers ?? []).filter((provider) =>
    !provider.domainVerified
  );
  const tokens = useQueries({
    queries: pendingProviders.map((provider) => ({
      queryKey: [...queryKey, "txt", provider.providerId],
      queryFn: async () => {
        const result = await ssoApi.requestVerification(provider.providerId);
        if (!result.ok) throw result;
        return result.data.domainVerificationToken;
      },
      enabled: view.kind === "list" || view.kind === "edit",
      retry: false,
      staleTime: Infinity,
    })),
  });
  const tokenOf = (providerId: string): string | undefined =>
    tokens[pendingProviders.findIndex((p) => p.providerId === providerId)]
      ?.data;
  const verifiedProviders = (data?.providers ?? []).filter((provider) =>
    provider.domainVerified
  );
  const canRequire = data !== undefined &&
    (data.enforce ||
      data.providers.some((provider) => provider.domainVerified));
  const checkDomain = (provider: SsoProvider) =>
    run(`check:${provider.providerId}`, async () => {
      const result = await ssoApi.verifyDomain(provider.providerId);
      const verified = result.ok ||
        (result.status === 409 && result.code === "DOMAIN_VERIFIED");
      const notFound = !verified && result.status === 502;
      setCheckFailed(notFound ? provider.providerId : null);
      setNotice(
        verified
          ? { tone: "success", key: "settings.sso.verify.done" }
          : notFound
          ? null
          : failure(result, "settings.sso.verify.error"),
      );
      await refresh();
    });
  const removingNow = removing
    ? data?.providers.find((row) => row.providerId === removing.providerId)
    : undefined;
  const stopRemoving = (providerId: string) => {
    setRemoving(null);
    setRemoveProblem(null);
    focusAfterPaint(() => document.getElementById(removeButtonId(providerId)));
  };
  const confirmRemoval = (provider: SsoProvider, stopRequiring: boolean) =>
    run(`remove:${provider.providerId}`, async () => {
      const name = { name: provider.providerId };
      const result = await ssoApi.remove(provider.providerId, stopRequiring);
      if (result.ok) {
        const rows = data?.providers ?? [];
        const index = rows.findIndex((row) =>
          row.providerId === provider.providerId
        );
        const next = rows[index + 1] ?? rows[index - 1];
        setRemoving(null);
        setRemoveProblem(null);
        setNotice({
          tone: "success",
          key: stopRequiring
            ? "settings.sso.provider.delete.removedStopRequiring"
            : "settings.sso.provider.delete.removed",
          values: name,
        });
        await refresh();
        focusAfterPaint(() =>
          document.getElementById(
            next ? editButtonId(next.providerId) : ADD_PROVIDER_ID,
          )
        );
        return;
      }
      if (result.status === 404) {
        setRemoving(null);
        setRemoveProblem(null);
        setNotice({
          tone: "information",
          key: "settings.sso.provider.delete.alreadyRemoved",
          values: name,
        });
        await refresh();
        return;
      }
      if (result.code === "SESSION_REQUIRED") {
        setRemoving(null);
        setNotice(failure(result, "settings.sso.sessionRequired"));
        return;
      }
      const outOfDate = result.status === 409 &&
        result.code === "SSO_LAST_PROVIDER_REQUIRED";
      setRemoveProblem(outOfDate ? "outOfDate" : "failed");
      if (outOfDate) await refresh();
    });
  const requireSwitchId = useId();
  const returnToRequireSwitch = () =>
    focusAfterPaint(() => document.getElementById(requireSwitchId));
  const toggle = (enforce: boolean) =>
    run("enforce", async () => {
      const result = await ssoApi.setEnforcement(organizationId ?? "", enforce);
      if (!result.ok) {
        setNotice(
          result.code === "SSO_PROVIDER_REQUIRED"
            ? { tone: "error", key: "settings.sso.enforce.needsProvider" }
            : failure(result, "settings.sso.enforce.error"),
        );
      }
      await refresh();
    });

  const pageNotice: Notice | null = organizationId === null
    ? { tone: "information", key: "settings.sso.noOrganization" }
    : overview.isError || overview.isPending
    ? null
    : notice;
  const title = view.kind === "add"
    ? "settings.sso.dialog.add.title"
    : view.kind === "edit"
    ? "settings.sso.dialog.edit.title"
    : "settings.sso.title";
  const backToList = () => setView({ kind: "list" });
  const heading = view.kind === "edit"
    ? translate(title, { name: view.provider.providerId })
    : translate(title);

  const banner = (value: Notice | null) =>
    value
      ? (
        <NoticeBanner tone={value.tone}>
          {translate(value.key, value.values)}
        </NoticeBanner>
      )
      : undefined;
  const showingOffline = offline && organizationId !== null &&
    overview.isPending;
  const addButton = (
    <Button
      id={ADD_PROVIDER_ID}
      type="button"
      onClick={() => setView({ kind: "add" })}
    >
      {translate("settings.sso.add")}
    </Button>
  );
  const stateNode = organizationId === null || showingOffline
    ? undefined
    : forbidden
    ? (
      <NoAccessState
        size="panel"
        description={translate("settings.sso.forbidden")}
        title={translate("settings.sso.forbiddenTitle")}
      />
    )
    : sessionRequired
    ? (
      <LoadFailedState
        size="panel"
        title={translate("settings.sso.sessionRequired")}
      />
    )
    : overview.isError
    ? (
      <LoadFailedState
        size="panel"
        action={{
          label: translate("core.actions.retry"),
          onClick: () => void overview.refetch(),
        }}
        title={translate("settings.sso.loadError")}
      />
    )
    : overview.isPending
    ? (
      <div
        aria-busy="true"
        aria-label={translate("settings.sso.loading")}
        className="flex flex-col gap-4"
        role="status"
      >
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    )
    : data && data.providers.length === 0
    ? (
      <>
        <NothingHereState
          size="panel"
          description={translate("settings.sso.empty.description")}
          title={translate("settings.sso.empty.title")}
        />
        <div className="flex justify-center">{addButton}</div>
      </>
    )
    : undefined;
  const noticeNode = offline && organizationId !== null && overview.isPending
    ? <OfflineRead page />
    : banner(pageNotice);

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <PageCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            { label: translate("settings.sso.section") },
          ]}
        />
      </ShellSlot>
      <PageFrame wide data-testid="organization-sso">
        <PageTitle
          bordered
          title={heading}
          subtitle={view.kind === "list"
            ? translate("settings.sso.description")
            : undefined}
          actions={view.kind === "list" && data && data.providers.length > 0
            ? addButton
            : undefined}
        />
        {noticeNode}
        {view.kind !== "list"
          ? (
            <Panel>
              {organizationId && data
                ? (
                  <ProviderForm
                    key={view.kind === "edit"
                      ? view.provider.providerId
                      : view.kind}
                    checkFailed={view.kind === "edit" &&
                      checkFailed === view.provider.providerId}
                    view={view.kind === "edit"
                      ? {
                        ...view,
                        provider:
                          data.providers.find((provider) =>
                            provider.providerId === view.provider.providerId
                          ) ?? view.provider,
                      }
                      : view}
                    organizationId={organizationId}
                    onCancel={backToList}
                    onSaved={async (saved) => {
                      backToList();
                      setNotice({ tone: "success", key: saved });
                      await refresh();
                    }}
                    checkDomain={checkDomain}
                    checking={busy?.startsWith("check:") ?? false}
                    token={view.kind === "edit"
                      ? tokenOf(view.provider.providerId)
                      : undefined}
                    failure={failure}
                  />
                )
                : null}
            </Panel>
          )
          : (
            <>
              {data && data.providers.length > 0
                ? (
                  <Panel title={translate("settings.sso.connection.title")}>
                    <ul
                      aria-label={translate("settings.sso.providers.caption")}
                      className="m-0 flex min-w-0 list-none flex-col divide-y p-0"
                    >
                      {data.providers.map((provider) => (
                        <li
                          key={provider.providerId}
                          className="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0 md:flex-row md:items-center md:justify-between"
                        >
                          <div className="flex min-w-0 flex-col items-start gap-0.5 text-sm">
                            <Button
                              data-slot="sso-provider-link"
                              variant="link"
                              className="h-auto cursor-pointer justify-start p-0 text-left font-medium break-words whitespace-normal text-foreground underline-offset-4 hover:underline focus-visible:underline"
                              onClick={() =>
                                setView({ kind: "edit", provider })}
                              type="button"
                            >
                              {`${provider.providerId} · ${
                                translate(
                                  `settings.sso.protocol.${provider.protocol}`,
                                )
                              }`}
                            </Button>
                            <span className="text-muted-foreground">
                              {provider.domain}
                            </span>
                          </div>
                          <div className="flex min-w-0 flex-col gap-2 md:items-end">
                            <ToneBadge
                              tone={provider.domainVerified
                                ? "success"
                                : "warning"}
                            >
                              {translate(
                                provider.domainVerified
                                  ? "settings.sso.status.enabled"
                                  : "settings.sso.domain.unverified",
                              )}
                            </ToneBadge>
                            {provider.domainVerified
                              ? null
                              : (
                                <span className="text-sm text-muted-foreground">
                                  {translate("settings.sso.verify.nextStep")}
                                </span>
                              )}
                            <div className="flex flex-wrap gap-2">
                              <Button
                                id={editButtonId(provider.providerId)}
                                type="button"
                                variant="outline"
                                aria-label={translate(
                                  "settings.sso.provider.editLabel",
                                  { name: provider.providerId },
                                )}
                                onClick={() =>
                                  setView({ kind: "edit", provider })}
                              >
                                {translate("settings.sso.provider.edit")}
                              </Button>
                              <Button
                                id={removeButtonId(provider.providerId)}
                                type="button"
                                variant="ghost"
                                className="text-destructive"
                                aria-label={translate(
                                  "settings.sso.provider.removeLabel",
                                  { name: provider.providerId },
                                )}
                                onClick={() => {
                                  setRemoveProblem(null);
                                  setRemoving(provider);
                                }}
                              >
                                {translate("settings.sso.provider.delete")}
                              </Button>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </Panel>
                )
                : stateNode
                ? <Panel>{stateNode}</Panel>
                : null}
              {data && tokens.some((query) => query.data)
                ? (
                  <Panel title={translate("settings.sso.verify.title")}>
                    {pendingProviders.map((provider, index) => {
                      const token = tokens[index]?.data;
                      return token
                        ? (
                          <DomainVerificationRecord
                            checkFailed={checkFailed === provider.providerId}
                            checking={busy === `check:${provider.providerId}`}
                            key={provider.providerId}
                            onCheck={() => void checkDomain(provider)}
                            provider={provider}
                            testId={`txt-${provider.providerId}`}
                            token={token}
                          />
                        )
                        : null;
                    })}
                  </Panel>
                )
                : null}
              {data
                ? (
                  <Panel title={translate("settings.sso.policy.title")}>
                    <div
                      className="flex flex-col gap-2 rounded-md p-3 data-[state=required]:bg-warning/10"
                      data-state={data.enforce ? "required" : "optional"}
                      data-testid="sso-enforcement"
                    >
                      <div className="flex items-center gap-3">
                        <Switch
                          aria-busy={busy === "enforce" || undefined}
                          checked={data.enforce}
                          disabled={!canRequire || busy === "enforce"}
                          id={requireSwitchId}
                          onCheckedChange={(checked) => {
                            if (checked) setConfirmingRequire(true);
                            else void toggle(false);
                          }}
                        />
                        <Label htmlFor={requireSwitchId}>
                          {translate("settings.sso.enforce.label")}
                        </Label>
                      </div>
                      {data.enforce
                        ? (
                          <p className="text-sm text-foreground">
                            {translate("settings.sso.enforce.breakGlass")}
                          </p>
                        )
                        : (
                          <p className="text-sm text-muted-foreground">
                            {translate(
                              canRequire
                                ? "settings.sso.require.help"
                                : data.providers.length > 0
                                ? "settings.sso.enforce.needsVerified"
                                : "settings.sso.enforce.needsProvider",
                            )}
                          </p>
                        )}
                    </div>
                  </Panel>
                )
                : null}
            </>
          )}
        {data && removingNow
          ? (
            <SsoRemoveDialog
              busy={busy === `remove:${removingNow.providerId}`}
              onCancel={() => stopRemoving(removingNow.providerId)}
              onConfirm={() =>
                void confirmRemoval(
                  removingNow,
                  removalSituation(data, removingNow) === "onlyVerified",
                )}
              problem={removeProblem}
              provider={removingNow}
              situation={removalSituation(data, removingNow)}
            />
          )
          : null}
        {data
          ? (
            <ConfirmDialog
              open={confirmingRequire}
              busy={busy === "enforce"}
              onOpenChange={(open) => {
                setConfirmingRequire(open);
                if (!open) returnToRequireSwitch();
              }}
              title={translate("settings.sso.require.confirm.title")}
              cancelAction={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setConfirmingRequire(false);
                    returnToRequireSwitch();
                  }}
                >
                  {translate("settings.sso.dialog.cancel")}
                </Button>
              }
              confirmAction={
                <LoadingButton
                  type="button"
                  loading={busy === "enforce"}
                  onClick={() => {
                    void toggle(true).then(() => {
                      setConfirmingRequire(false);
                      returnToRequireSwitch();
                    });
                  }}
                >
                  {translate("settings.sso.require.confirm.confirm")}
                </LoadingButton>
              }
            >
              <p className="text-foreground">
                {verifiedProviders.length === 1
                  ? translate("settings.sso.require.confirm.body", {
                    organization: organization.data?.name ??
                      translate(
                        "settings.sso.require.confirm.thisOrganization",
                      ),
                    provider: verifiedProviders[0]?.providerId ?? "",
                  })
                  : translate("settings.sso.require.confirm.bodyMany", {
                    organization: organization.data?.name ??
                      translate(
                        "settings.sso.require.confirm.thisOrganization",
                      ),
                  })}
              </p>
            </ConfirmDialog>
          )
          : null}
      </PageFrame>
    </>
  );
}

function ProviderForm({
  view,
  organizationId,
  token,
  checking,
  checkFailed,
  checkDomain,
  failure,
  onCancel,
  onSaved,
}: {
  readonly view: Exclude<View, { kind: "list" }>;
  readonly organizationId: string;
  readonly token: string | undefined;
  readonly checking: boolean;
  readonly checkFailed: boolean;
  readonly checkDomain: (provider: SsoProvider) => Promise<void>;
  readonly failure: (
    result: { status: number; code: string },
    fallback: MessageKey,
  ) => Notice;
  readonly onCancel: () => void;
  readonly onSaved: (notice: MessageKey) => Promise<void>;
}) {
  const { translate } = useI18n();
  const ids = {
    provider: useId(),
    domain: useId(),
    issuer: useId(),
    clientId: useId(),
    secret: useId(),
    metadata: useId(),
    protocolLabel: useId(),
  };
  const editing = view.kind === "edit" ? view.provider : null;
  const [protocol, setProtocol] = useState<Protocol>("oidc");
  const kind: Protocol = editing ? editing.protocol : protocol;
  const [providerId, setProviderId] = useState(editing?.providerId ?? "");
  const [domain, setDomain] = useState(editing?.domain ?? "");
  const [issuer, setIssuer] = useState(editing?.issuer ?? "");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [metadata, setMetadata] = useState("");
  const [problem, setProblem] = useState<Notice | null>(null);
  const [issuerError, setIssuerError] = useState<MessageKey | null>(null);
  const [metadataError, setMetadataError] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);
  const unchanged = editing !== null &&
    domain.trim() === editing.domain &&
    (kind === "oidc"
      ? issuer.trim() === editing.issuer && clientId.trim() === "" &&
        clientSecret === ""
      : metadata.trim() === "");
  const fail = (
    result: { status: number; code: string },
    fallback: MessageKey,
  ) => {
    if (kind === "oidc" && result.code.startsWith(DISCOVERY_FAILURE_PREFIX)) {
      setIssuerError("settings.sso.field.issuer.unresolved");
      document.getElementById(ids.issuer)?.focus();
      return;
    }
    setProblem(failure(result, fallback));
  };

  const save = async () => {
    if (saving) return;
    setIssuerError(null);
    setMetadataError(null);
    setProblem(null);
    if (
      kind === "oidc" && issuer.trim() !== "" &&
      !LINK_PATTERN.test(issuer.trim())
    ) {
      setIssuerError("settings.sso.field.issuer.notAddress");
      document.getElementById(ids.issuer)?.focus();
      return;
    }
    if (kind === "saml" && LINK_PATTERN.test(metadata.trim())) {
      setMetadataError("settings.sso.field.metadata.isLink");
      document.getElementById(ids.metadata)?.focus();
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const samlEntryPoint = kind === "saml" && metadata.trim()
          ? readSamlEntryPoint(metadata.trim())
          : undefined;
        if (samlEntryPoint === null) {
          setProblem({
            tone: "error",
            key: "settings.sso.dialog.metadataInvalid",
          });
          return;
        }
        const result = await ssoApi.updateProvider(editing.providerId, {
          ...(domain.trim() !== editing.domain
            ? { domain: domain.trim() }
            : {}),
          ...(kind === "oidc" && issuer.trim() !== editing.issuer
            ? { issuer: issuer.trim() }
            : {}),
          ...(kind === "oidc" && (clientId.trim() || clientSecret)
            ? {
              oidcConfig: {
                ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
                ...(clientSecret ? { clientSecret } : {}),
              },
            }
            : {}),
          ...(samlEntryPoint
            ? {
              samlConfig: {
                entryPoint: samlEntryPoint,
                idpMetadata: { metadata: metadata.trim() },
              },
            }
            : {}),
        });
        if (!result.ok) {
          fail(result, "settings.sso.dialog.error");
          return;
        }
        await onSaved("settings.sso.provider.updated");
        return;
      }
      const result = kind === "oidc"
        ? await ssoApi.registerOidc(organizationId, {
          providerId: providerId.trim(),
          domain: domain.trim(),
          issuer: issuer.trim(),
          clientId: clientId.trim(),
          clientSecret,
        })
        : await ssoApi.registerSaml(organizationId, {
          providerId: providerId.trim(),
          domain: domain.trim(),
          metadata: metadata.trim(),
        });
      if (!result.ok) {
        fail(result, "settings.sso.dialog.error");
        return;
      }
      await onSaved("settings.sso.provider.saved");
    } finally {
      setSaving(false);
    }
  };
  const showTxt = editing !== null && !editing.domainVerified;
  const issuerHint = translate("settings.sso.field.issuer.hint");
  const issuerMessage = issuerError ? translate(issuerError) : undefined;
  const metadataHint = translate("settings.sso.field.metadata.hint");
  const metadataMessage = metadataError ? translate(metadataError) : undefined;
  const providerHint = translate("settings.sso.field.providerId.hint");
  const clientIdHint = `${translate("settings.sso.field.clientId.hint")}${
    editing ? ` ${translate("settings.sso.field.keepClientId")}` : ""
  }`;
  const secretHint = `${translate("settings.sso.field.clientSecret.hint")}${
    editing ? ` ${translate("settings.sso.field.keepSecret")}` : ""
  }`;
  const domainHint = translate("settings.sso.field.domain.hint");
  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {editing ? null : (
        <>
          <div className="flex flex-col gap-2" data-testid="sso-protocol">
            <span className="text-sm font-medium" id={ids.protocolLabel}>
              {translate("settings.sso.protocol.label")}
            </span>
            <RadioGroup
              aria-labelledby={ids.protocolLabel}
              className="flex flex-wrap gap-4"
              name="sso-protocol"
              value={protocol}
              onValueChange={(value) => setProtocol(value as Protocol)}
            >
              {(["saml", "oidc"] as const).map((value) => (
                <div className="flex items-center gap-2" key={value}>
                  <RadioGroupItem
                    id={`${ids.protocolLabel}-${value}`}
                    value={value}
                  />
                  <Label htmlFor={`${ids.protocolLabel}-${value}`}>
                    {translate(
                      value === "saml"
                        ? "settings.sso.protocol.saml"
                        : "settings.sso.protocol.oidc.long",
                    )}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            <p className="text-sm text-muted-foreground">
              {translate("settings.sso.protocol.help")}
            </p>
          </div>
          <FormField
            htmlFor={ids.provider}
            hint={providerHint}
            label={translate("settings.sso.field.providerId")}
          >
            <Input
              id={ids.provider}
              name="providerId"
              autoComplete="off"
              aria-describedby={fieldDescription(
                ids.provider,
                undefined,
                providerHint,
              )}
              placeholder={translate(
                "settings.sso.field.providerId.placeholder",
              )}
              type="text"
              value={providerId}
              onChange={(event) => setProviderId(event.target.value)}
            />
          </FormField>
        </>
      )}
      {kind === "oidc"
        ? (
          <>
            <FormField
              htmlFor={ids.issuer}
              hint={issuerHint}
              label={translate("settings.sso.field.issuer")}
              error={issuerMessage}
            >
              <Input
                id={ids.issuer}
                aria-invalid={issuerError !== null || undefined}
                name="issuer"
                autoComplete="off"
                aria-describedby={fieldDescription(
                  ids.issuer,
                  issuerMessage,
                  issuerHint,
                )}
                placeholder={translate(
                  "settings.sso.field.issuer.placeholder",
                )}
                type="text"
                inputMode="url"
                value={issuer}
                onChange={(event) => setIssuer(event.target.value)}
              />
            </FormField>
            <FormField
              htmlFor={ids.clientId}
              hint={clientIdHint}
              label={translate("settings.sso.field.clientId")}
            >
              <Input
                id={ids.clientId}
                name="clientId"
                autoComplete="off"
                aria-describedby={fieldDescription(
                  ids.clientId,
                  undefined,
                  clientIdHint,
                )}
                type="text"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
              />
            </FormField>
            <AuthPasswordField
              id={ids.secret}
              name="clientSecret"
              autoComplete="new-password"
              hint={secretHint}
              label={translate("settings.sso.field.clientSecret")}
              value={clientSecret}
              onChange={setClientSecret}
              revealLabels={{
                show: translate("settings.sso.field.clientSecret.show"),
                hide: translate("settings.sso.field.clientSecret.hide"),
              }}
            />
          </>
        )
        : (
          <FormField
            htmlFor={ids.metadata}
            hint={metadataHint}
            label={translate("settings.sso.field.metadata")}
            error={metadataMessage}
          >
            <Textarea
              aria-describedby={fieldDescription(
                ids.metadata,
                metadataMessage,
                metadataHint,
              )}
              aria-invalid={metadataError !== null || undefined}
              className="min-h-40 font-mono text-xs"
              id={ids.metadata}
              name="metadata"
              placeholder={translate(
                "settings.sso.field.metadata.placeholder",
              )}
              value={metadata}
              onChange={(event) => setMetadata(event.target.value)}
            />
          </FormField>
        )}
      <FormField
        htmlFor={ids.domain}
        hint={domainHint}
        label={translate("settings.sso.field.domain")}
      >
        <Input
          id={ids.domain}
          name="domain"
          autoComplete="off"
          aria-describedby={fieldDescription(ids.domain, undefined, domainHint)}
          placeholder={translate("settings.sso.field.domain.placeholder")}
          type="text"
          value={domain}
          onChange={(event) => setDomain(event.target.value)}
        />
      </FormField>
      {showTxt
        ? (
          <section className="flex flex-col gap-2">
            <h2 className="m-0 text-base font-medium">
              {translate("settings.sso.verify.title")}
            </h2>
            <DomainVerificationRecord
              checkFailed={checkFailed}
              checking={checking || saving}
              onCheck={() => void checkDomain(editing!)}
              provider={editing!}
              token={token}
            />
          </section>
        )
        : null}
      {problem
        ? (
          <NoticeBanner tone={problem.tone}>
            {translate(problem.key)}
          </NoticeBanner>
        )
        : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {translate("settings.sso.dialog.cancel")}
        </Button>
        <LoadingButton type="submit" loading={saving} disabled={unchanged}>
          {translate("settings.sso.dialog.save")}
        </LoadingButton>
      </div>
    </form>
  );
}
