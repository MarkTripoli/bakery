import { type FormEvent, type ReactNode, useId, useState } from "react";
import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ExistingAppStatus,
  type ExistingAppValues,
  ExistingGitHubAppForm,
  type StoredSecretRevisions,
} from "./ExistingGitHubAppForm.tsx";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";

/** Coarse callback outcome the server carries in `?githubAppRegistration=`. */
export type RegistrationOutcome =
  | "registered"
  | "state_rejected"
  | "already_registered"
  | "conversion_failed"
  | "storage_failed";

export type IntegrationsView =
  | "loading"
  | "error"
  | "forbidden"
  | "unregistered"
  | "registered";

export type RegisteredApp = {
  readonly name: string;
  readonly appId: number;
  readonly slug: string;
  readonly ownerLogin: string;
  readonly ownerType: string;
  readonly registeredAt: string | null;
  readonly public: boolean | null;
  readonly permissions: readonly (readonly [name: string, level: string])[];
  /** Active revision of each stored secret; never a value. */
  readonly secrets: StoredSecretRevisions;
};

/** The existing-App form's typed values, outcome and callbacks, owned by the page. */
export type ExistingAppForm = {
  readonly values: ExistingAppValues;
  readonly status: ExistingAppStatus;
  readonly onChange: (field: keyof ExistingAppValues, value: string) => void;
  readonly onSubmit: () => void;
};

/** Single-use values GitHub needs; held only until the form posts. */
export type ManifestHandoff = {
  readonly registrationUrl: string;
  readonly manifest: string;
  readonly state: string;
};

/** GitHub's App name limit; names are also unique across github.com. */
export const APP_NAME_MAX_LENGTH = 34;

/** The trimmed name when GitHub would accept its length, else null. */
export function parseAppName(value: string): string | null {
  const name = value.trim();
  return name.length >= 1 && name.length <= APP_NAME_MAX_LENGTH ? name : null;
}

export type AppOwner = "account" | "organization";

export type AppOwnerChoice = {
  readonly owner: AppOwner;
  readonly organizationLogin: string;
  readonly anyAccount: boolean;
  readonly onOwnerChange: (owner: AppOwner) => void;
  readonly onOrganizationLoginChange: (value: string) => void;
  readonly onAnyAccountChange: (anyAccount: boolean) => void;
};

export function parseOrganizationLogin(value: string): string | null {
  const login = value.trim();
  return login.length >= 1 ? login : null;
}

export function appAdvancedSettingsUrl(app: RegisteredApp): string {
  const slug = encodeURIComponent(app.slug);
  return app.ownerType === "Organization"
    ? `https://github.com/organizations/${
      encodeURIComponent(app.ownerLogin)
    }/settings/apps/${slug}/advanced`
    : `https://github.com/settings/apps/${slug}/advanced`;
}

export type CreateStatus =
  | "idle"
  | "starting"
  | "handoff"
  | "unavailable"
  | "failed";

export type InstallationIntegrationsScreenProps = {
  readonly view: IntegrationsView;
  readonly app: RegisteredApp | null;
  readonly outcome: RegistrationOutcome | null;
  readonly createStatus: CreateStatus;
  readonly handoff: ManifestHandoff | null;
  /** The App name the manifest asks GitHub for. */
  readonly appName: string;
  readonly onAppNameChange: (value: string) => void;
  readonly ownerChoice: AppOwnerChoice;
  readonly onCreate: () => void;
  readonly onReload: () => void;
  readonly onDismissOutcome: () => void;
  readonly existingApp: ExistingAppForm;
  /** Provider OAuth client credential sections, rendered below the GitHub App area. */
  readonly providerCredentials?: ReactNode;
  /** The object storage section, rendered below the GitHub App area. */
  readonly storage?: ReactNode;
  readonly tab: IntegrationsTab;
  readonly onTab: (tab: IntegrationsTab) => void;
};

export type IntegrationsTab = "app" | "replace" | "providers" | "storage";

export function parseIntegrationsTab(
  value: unknown,
): IntegrationsTab | undefined {
  return value === "app" || value === "replace" || value === "providers" ||
      value === "storage"
    ? value
    : undefined;
}

const OUTCOME_COPY: Readonly<
  Record<
    Exclude<RegistrationOutcome, "registered">,
    {
      readonly tone: "error" | "information";
      readonly body: MessageKey;
      readonly title?: MessageKey;
      readonly retry: boolean;
    }
  >
> = {
  state_rejected: {
    tone: "error",
    title: "settings.integrations.outcome.stateRejected.title",
    body: "settings.integrations.outcome.stateRejected.body",
    retry: true,
  },
  already_registered: {
    tone: "information",
    body: "settings.integrations.outcome.alreadyRegistered",
    retry: false,
  },
  conversion_failed: {
    tone: "error",
    body: "settings.integrations.outcome.conversionFailed",
    retry: true,
  },
  storage_failed: {
    tone: "error",
    body: "settings.integrations.outcome.storageFailed",
    retry: true,
  },
};

export function InstallationIntegrationsScreen(
  {
    view,
    app,
    outcome,
    createStatus,
    handoff,
    appName,
    onAppNameChange,
    ownerChoice,
    onCreate,
    onReload,
    onDismissOutcome,
    existingApp,
    providerCredentials,
    storage,
    tab,
    onTab,
  }: InstallationIntegrationsScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const offline = useOffline();
  const appNameId = useId();
  const organizationId = useId();
  const [organizationTouched, setOrganizationTouched] = useState(false);
  const tabbed = view === "registered" || view === "unregistered";
  const active: IntegrationsTab = tab === "replace" && view !== "registered"
    ? "app"
    : tab;
  const showGithub = active === "app" || active === "replace";
  const busy = createStatus === "starting" || createStatus === "handoff";
  const appNameValid = parseAppName(appName) !== null;
  const forOrganization = ownerChoice.owner === "organization";
  const organizationValid = !forOrganization ||
    parseOrganizationLogin(ownerChoice.organizationLogin) !== null;
  const organizationName = forOrganization
    ? parseOrganizationLogin(ownerChoice.organizationLogin)
    : null;
  const ownerName = organizationName ??
    translate("settings.integrations.install.yourAccount");
  const submitCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!organizationValid) {
      setOrganizationTouched(true);
      globalThis.document?.getElementById(organizationId)?.focus();
      return;
    }
    if (appNameValid && !busy) onCreate();
  };
  const showOrganizationError = organizationTouched && !organizationValid;
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone })
        .format(new Date(value))
      : "";
  const ownerType = (value: string) =>
    value === "Organization"
      ? translate("settings.integrations.owner.organization")
      : value === "User"
      ? translate("settings.integrations.owner.user")
      : value;
  const failed = outcome && outcome !== "registered"
    ? OUTCOME_COPY[outcome]
    : null;
  const canCreate = view === "unregistered";
  const githubHeading = (
    <UI.Inline gap="compact">
      <UI.ProviderMark name="GitHub" provider="github" size="header" />
      {translate("settings.integrations.github.heading")}
    </UI.Inline>
  );
  const createForm = (
    <form
      aria-busy={busy || undefined}
      data-testid="github-app-create"
      noValidate
      onSubmit={submitCreate}
    >
      <UI.Stack gap="standard">
        <UI.Field
          error={appNameValid
            ? undefined
            : translate("settings.integrations.appName.invalid", {
              max: APP_NAME_MAX_LENGTH,
            })}
          hint={translate("settings.integrations.appName.hint", {
            max: APP_NAME_MAX_LENGTH,
          })}
          htmlFor={appNameId}
          label={translate("settings.integrations.appName")}
          required
          state={appNameValid ? "default" : "invalid"}
        >
          <UI.TextInput
            autoComplete="off"
            disabled={busy}
            id={appNameId}
            invalid={!appNameValid}
            name="appName"
            onChange={onAppNameChange}
            required
            type="text"
            value={appName}
          />
        </UI.Field>
        <UI.Stack
          aria-label={translate("settings.integrations.owner.question")}
          gap="tight"
          role="radiogroup"
        >
          <UI.Heading level="section">
            {translate("settings.integrations.owner.question")}
          </UI.Heading>
          <UI.PresetOption
            checked={!forOrganization}
            disabled={busy}
            name="github-app-owner"
            onChange={() => ownerChoice.onOwnerChange("account")}
            title={translate("settings.integrations.owner.yourAccount")}
            value="account"
          />
          <UI.PresetOption
            checked={forOrganization}
            disabled={busy}
            name="github-app-owner"
            onChange={() => ownerChoice.onOwnerChange("organization")}
            title={translate("settings.integrations.owner.anOrganization")}
            value="organization"
          />
          {forOrganization
            ? (
              <UI.Field
                error={showOrganizationError
                  ? translate("settings.integrations.organization.missing")
                  : undefined}
                hint={translate("settings.integrations.organization.hint")}
                htmlFor={organizationId}
                label={translate("settings.integrations.organization")}
                required
                state={showOrganizationError ? "invalid" : "default"}
              >
                <UI.TextInput
                  autoComplete="off"
                  disabled={busy}
                  id={organizationId}
                  invalid={showOrganizationError}
                  name="organizationLogin"
                  onChange={ownerChoice.onOrganizationLoginChange}
                  required
                  type="text"
                  value={ownerChoice.organizationLogin}
                />
              </UI.Field>
            )
            : null}
        </UI.Stack>
        <UI.Stack
          aria-label={translate("settings.integrations.install.question")}
          gap="tight"
          role="radiogroup"
        >
          <UI.Heading level="section">
            {translate("settings.integrations.install.question")}
          </UI.Heading>
          <UI.PresetOption
            checked={ownerChoice.anyAccount}
            description={translate("settings.integrations.install.anyHint")}
            disabled={busy}
            name="github-app-install"
            onChange={() => ownerChoice.onAnyAccountChange(true)}
            title={translate("settings.integrations.install.any")}
            value="any"
          />
          <UI.PresetOption
            checked={!ownerChoice.anyAccount}
            description={translate("settings.integrations.install.onlyHint")}
            disabled={busy}
            name="github-app-install"
            onChange={() => ownerChoice.onAnyAccountChange(false)}
            title={translate("settings.integrations.install.only", {
              owner: ownerName,
            })}
            value="only"
          />
        </UI.Stack>
        {createStatus === "failed" || createStatus === "unavailable"
          ? (
            <UI.InlineNotice
              action={
                <UI.Button onClick={onCreate} type="button" variant="secondary">
                  {translate("settings.integrations.retry")}
                </UI.Button>
              }
              tone="error"
            >
              {translate(
                createStatus === "failed"
                  ? "settings.integrations.createFailed"
                  : "settings.integrations.setupUnavailable",
              )}
            </UI.InlineNotice>
          )
          : null}
        <div>
          <UI.Button
            disabled={busy || !appNameValid}
            loading={createStatus === "starting"}
            type="submit"
          >
            {translate(
              busy
                ? "settings.integrations.creating"
                : "settings.integrations.create",
            )}
          </UI.Button>
        </div>
      </UI.Stack>
    </form>
  );
  return (
    <UI.SettingsContent
      data-page="installation-integrations"
      data-testid="installation-integrations"
    >
      <UI.IntegrationAppRegistration
        description={translate("settings.integrations.description")}
        notices={
          <>
            {view === "loading"
              ? (
                <LoadingArea page>
                  <UI.AlertBanner aria-busy="true" tone="information">
                    {translate("settings.integrations.loading")}
                  </UI.AlertBanner>
                </LoadingArea>
              )
              : null}
            {view === "forbidden"
              ? (
                <UI.AlertBanner tone="information">
                  {translate("settings.integrations.forbidden")}
                </UI.AlertBanner>
              )
              : null}
            {view === "error"
              ? (
                <UI.AlertBanner
                  action={
                    <UI.Button onClick={onReload} type="button">
                      {translate("settings.integrations.retry")}
                    </UI.Button>
                  }
                  tone="error"
                >
                  {translate("settings.integrations.loadError")}
                </UI.AlertBanner>
              )
              : null}
            {outcome === "registered" && view === "registered"
              ? (
                <UI.AlertBanner
                  onDismiss={onDismissOutcome}
                  tone="success"
                >
                  {translate("settings.integrations.outcome.registered")}
                </UI.AlertBanner>
              )
              : null}
            {failed && view !== "loading" && view !== "forbidden" &&
                view !== "error"
              ? (
                <UI.AlertBanner
                  action={failed.retry && canCreate
                    ? (
                      <UI.Button
                        disabled={busy || !appNameValid}
                        onClick={onCreate}
                        type="button"
                      >
                        {translate("settings.integrations.outcome.retry")}
                      </UI.Button>
                    )
                    : undefined}
                  onDismiss={onDismissOutcome}
                  tone={failed.tone}
                >
                  {failed.title ? `${translate(failed.title)} ` : ""}
                  {translate(failed.body)}
                </UI.AlertBanner>
              )
              : null}
            {createStatus === "handoff"
              ? (
                <UI.AlertBanner tone="information">
                  {translate("settings.integrations.handoff")}
                </UI.AlertBanner>
              )
              : null}
            {existingApp.status === "saved"
              ? (
                <UI.AlertBanner tone="success">
                  {translate("settings.integrations.existing.saved")}
                </UI.AlertBanner>
              )
              : null}
          </>
        }
        state={view === "loading" && offline ? "offline" : view}
        title={translate("settings.integrations.title")}
      >
        {tabbed
          ? (
            <UI.Tabs
              aria-label={translate("settings.integrations.tabs.label")}
              onSelect={(id) => {
                const next = parseIntegrationsTab(id);
                if (next) onTab(next);
              }}
              selectedId={active}
              tabs={[
                {
                  id: "app",
                  label: translate("settings.integrations.tabs.app"),
                  content: null,
                },
                ...(view === "registered"
                  ? [{
                    id: "replace",
                    label: translate("settings.integrations.tabs.replace"),
                    content: null,
                  }]
                  : []),
                {
                  id: "providers",
                  label: translate("settings.integrations.tabs.providers"),
                  content: null,
                },
                {
                  id: "storage",
                  label: translate("settings.integrations.tabs.storage"),
                  content: null,
                },
              ]}
              variant="route"
            />
          )
          : null}
        {showGithub && view === "unregistered"
          ? (
            <>
              <UI.Panel>
                <UI.PanelHead title={githubHeading} />
                <UI.Stack gap="tight">
                  <UI.Text variant="strong">
                    {translate("settings.integrations.unregistered.title")}
                  </UI.Text>
                  <UI.Text variant="muted">
                    {translate(
                      "settings.integrations.unregistered.description",
                    )}
                  </UI.Text>
                </UI.Stack>
                {createForm}
              </UI.Panel>
              <UI.Panel>
                <UI.Disclosure
                  summary={translate("settings.integrations.existing.heading")}
                >
                  <ExistingGitHubAppForm
                    heading={false}
                    mode="register"
                    onChange={existingApp.onChange}
                    onSubmit={existingApp.onSubmit}
                    status={existingApp.status}
                    stored={null}
                    values={existingApp.values}
                  />
                </UI.Disclosure>
              </UI.Panel>
            </>
          )
          : null}
        {showGithub && view === "registered" && app
          ? (
            <>
              {active === "app"
                ? (
                  <>
                    <UI.Panel>
                      <UI.PanelHead title={githubHeading} />
                      <UI.DescriptionList>
                        <UI.DescriptionItem
                          description={app.name}
                          title={translate(
                            "settings.integrations.registered.name",
                          )}
                        />
                        <UI.DescriptionItem
                          description={String(app.appId)}
                          title={translate(
                            "settings.integrations.registered.id",
                          )}
                        />
                        <UI.DescriptionItem
                          description={app.slug}
                          title={translate(
                            "settings.integrations.registered.slug",
                          )}
                        />
                        <UI.DescriptionItem
                          description={translate(
                            "settings.integrations.registered.ownerType",
                            {
                              login: app.ownerLogin,
                              type: ownerType(app.ownerType),
                            },
                          )}
                          title={translate(
                            "settings.integrations.registered.owner",
                          )}
                        />
                        <UI.DescriptionItem
                          description={
                            <UI.Stack gap="tight">
                              <UI.Text>
                                {app.public === true
                                  ? translate(
                                    "settings.integrations.whoCanInstall.any",
                                  )
                                  : app.public === false
                                  ? translate(
                                    "settings.integrations.whoCanInstall.only",
                                    {
                                      owner: app.ownerType === "Organization"
                                        ? app.ownerLogin
                                        : translate(
                                          "settings.integrations.install.yourAccount",
                                        ),
                                    },
                                  )
                                  : translate(
                                    "settings.integrations.whoCanInstall.unknown",
                                  )}
                              </UI.Text>
                              {app.public === true ? null : (
                                <UI.Link
                                  href={appAdvancedSettingsUrl(app)}
                                  variant="external"
                                >
                                  {translate(
                                    "settings.integrations.whoCanInstall.change",
                                  )}
                                </UI.Link>
                              )}
                            </UI.Stack>
                          }
                          title={translate(
                            "settings.integrations.whoCanInstall",
                          )}
                        />
                        {app.registeredAt
                          ? (
                            <UI.DescriptionItem
                              description={date(app.registeredAt)}
                              title={translate(
                                "settings.integrations.registered.registeredAt",
                              )}
                            />
                          )
                          : null}
                      </UI.DescriptionList>
                    </UI.Panel>
                    <UI.Panel>
                      <UI.PanelHead
                        title={translate(
                          "settings.integrations.permissions.heading",
                        )}
                      />
                      {app.permissions.length === 0
                        ? (
                          <UI.Text variant="muted">
                            {translate(
                              "settings.integrations.permissions.empty",
                            )}
                          </UI.Text>
                        )
                        : (
                          <UI.CapabilityList
                            aria-label={translate(
                              "settings.integrations.permissions.label",
                            )}
                            items={app.permissions.map(([name, level]) => ({
                              id: name,
                              title: name,
                              value: level === "read" || level === "write" ||
                                  level === "admin"
                                ? translate(
                                  `settings.integrations.permission.${level}`,
                                )
                                : level,
                            }))}
                            variant="access"
                          />
                        )}
                      <UI.Text variant="muted">
                        {translate("settings.integrations.secrets.note")}
                      </UI.Text>
                    </UI.Panel>
                  </>
                )
                : (
                  <UI.Panel>
                    <UI.PanelHead title={githubHeading} />
                    <ExistingGitHubAppForm
                      mode="replace"
                      onChange={existingApp.onChange}
                      onSubmit={existingApp.onSubmit}
                      status={existingApp.status}
                      stored={app.secrets}
                      values={existingApp.values}
                    />
                  </UI.Panel>
                )}
            </>
          )
          : null}
        {tabbed && active === "providers" ? providerCredentials : null}
        {tabbed && active === "storage" ? storage : null}
        {handoff
          ? (
            <UI.HandoffForm
              action={handoff.registrationUrl}
              autoSubmit
              data-testid="github-manifest-handoff"
              fields={{ manifest: handoff.manifest, state: handoff.state }}
            />
          )
          : null}
      </UI.IntegrationAppRegistration>
      {tabbed ? null : (
        <>
          {providerCredentials}
          {storage}
        </>
      )}
    </UI.SettingsContent>
  );
}
