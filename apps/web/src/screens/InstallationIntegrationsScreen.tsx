import {
  type FormEvent,
  type FormHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { InlineLink } from "@/components/ui/inline-link";
import {
  DetailItem,
  DetailList,
  Notice,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import { FormField, fieldDescription } from "@/components/form-field";
import { ProviderMark } from "@/components/provider-mark";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ExistingAppStatus,
  type ExistingAppValues,
  ExistingGitHubAppForm,
  type StoredSecretRevisions,
} from "./ExistingGitHubAppForm.tsx";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";
import { DismissButton } from "../pages/integrations/connection-layout.tsx";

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

const NEW_TAB_HINT = " (opens in a new tab)";

function PresetRadio(
  { value, title, description, disabled }: Readonly<{
    value: string;
    title: ReactNode;
    description?: ReactNode;
    disabled: boolean;
  }>,
) {
  const id = useId();
  return (
    <label
      className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-[state=checked]:border-primary has-disabled:cursor-not-allowed has-disabled:opacity-60 pointer-coarse:min-h-11"
      htmlFor={`${id}-radio`}
    >
      <RadioGroupItem
        aria-describedby={description ? `${id}-description` : undefined}
        aria-labelledby={`${id}-title`}
        className="mt-0.5"
        disabled={disabled}
        id={`${id}-radio`}
        value={value}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium" id={`${id}-title`}>
          {title}
        </span>
        {description
          ? (
            <span
              className="text-xs text-muted-foreground"
              id={`${id}-description`}
            >
              {description}
            </span>
          )
          : null}
      </span>
    </label>
  );
}

function ManifestHandoffForm(
  { action, fields, ...props }:
    & Omit<FormHTMLAttributes<HTMLFormElement>, "action" | "children">
    & Readonly<{ action: string; fields: Readonly<Record<string, string>> }>,
) {
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (submitted.current) return;
    submitted.current = true;
    form.current?.submit();
  }, []);
  return (
    <form
      {...props}
      action={action}
      className="sr-only"
      method="post"
      ref={form}
    >
      {Object.entries(fields).map(([name, value]) => (
        <Input key={name} name={name} type="hidden" value={value} />
      ))}
    </form>
  );
}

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
    <span className="inline-flex items-center gap-2">
      <ProviderMark name="GitHub" provider="github" />
      {translate("settings.integrations.github.heading")}
    </span>
  );
  const appNameError = appNameValid ? undefined : translate(
    "settings.integrations.appName.invalid",
    { max: APP_NAME_MAX_LENGTH },
  );
  const appNameHint = translate("settings.integrations.appName.hint", {
    max: APP_NAME_MAX_LENGTH,
  });
  const organizationError = showOrganizationError
    ? translate("settings.integrations.organization.missing")
    : undefined;
  const organizationHint = translate("settings.integrations.organization.hint");
  const createForm = (
    <form
      aria-busy={busy || undefined}
      data-testid="github-app-create"
      noValidate
      onSubmit={submitCreate}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <FormField
          error={appNameError}
          hint={appNameHint}
          htmlFor={appNameId}
          label={translate("settings.integrations.appName")}
          required
        >
          <Input
            aria-describedby={fieldDescription(
              appNameId,
              appNameError,
              appNameHint,
            )}
            aria-invalid={!appNameValid || undefined}
            autoComplete="off"
            disabled={busy}
            id={appNameId}
            name="appName"
            onChange={(event) => onAppNameChange(event.target.value)}
            required
            type="text"
            value={appName}
          />
        </FormField>
        <RadioGroup
          aria-label={translate("settings.integrations.owner.question")}
          className="flex min-w-0 flex-col gap-2"
          name="github-app-owner"
          onValueChange={(value) =>
            ownerChoice.onOwnerChange(
              value === "organization" ? "organization" : "account",
            )}
          value={forOrganization ? "organization" : "account"}
        >
          <h3 className="m-0 text-sm font-medium">
            {translate("settings.integrations.owner.question")}
          </h3>
          <PresetRadio
            disabled={busy}
            title={translate("settings.integrations.owner.yourAccount")}
            value="account"
          />
          <PresetRadio
            disabled={busy}
            title={translate("settings.integrations.owner.anOrganization")}
            value="organization"
          />
          {forOrganization
            ? (
              <FormField
                error={organizationError}
                hint={organizationHint}
                htmlFor={organizationId}
                label={translate("settings.integrations.organization")}
                required
              >
                <Input
                  aria-describedby={fieldDescription(
                    organizationId,
                    organizationError,
                    organizationHint,
                  )}
                  aria-invalid={showOrganizationError || undefined}
                  autoComplete="off"
                  disabled={busy}
                  id={organizationId}
                  name="organizationLogin"
                  onChange={(event) =>
                    ownerChoice.onOrganizationLoginChange(event.target.value)}
                  required
                  type="text"
                  value={ownerChoice.organizationLogin}
                />
              </FormField>
            )
            : null}
        </RadioGroup>
        <RadioGroup
          aria-label={translate("settings.integrations.install.question")}
          className="flex min-w-0 flex-col gap-2"
          name="github-app-install"
          onValueChange={(value) =>
            ownerChoice.onAnyAccountChange(value === "any")}
          value={ownerChoice.anyAccount ? "any" : "only"}
        >
          <h3 className="m-0 text-sm font-medium">
            {translate("settings.integrations.install.question")}
          </h3>
          <PresetRadio
            description={translate("settings.integrations.install.anyHint")}
            disabled={busy}
            title={translate("settings.integrations.install.any")}
            value="any"
          />
          <PresetRadio
            description={translate("settings.integrations.install.onlyHint")}
            disabled={busy}
            title={translate("settings.integrations.install.only", {
              owner: ownerName,
            })}
            value="only"
          />
        </RadioGroup>
        {createStatus === "failed" || createStatus === "unavailable"
          ? (
            <Notice
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={onCreate}
                  type="button"
                  variant="outline"
                >
                  {translate("settings.integrations.retry")}
                </Button>
              }
              tone="error"
            >
              {translate(
                createStatus === "failed"
                  ? "settings.integrations.createFailed"
                  : "settings.integrations.setupUnavailable",
              )}
            </Notice>
          )
          : null}
        <div>
          <Button
            aria-busy={createStatus === "starting" || undefined}
            className="pointer-coarse:h-11"
            disabled={busy || !appNameValid}
            type="submit"
          >
            {createStatus === "starting"
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate(
              busy
                ? "settings.integrations.creating"
                : "settings.integrations.create",
            )}
          </Button>
        </div>
      </div>
    </form>
  );
  const tabs: readonly {
    readonly id: IntegrationsTab;
    readonly label: string;
  }[] = [
    { id: "app", label: translate("settings.integrations.tabs.app") },
    ...(view === "registered"
      ? [{
        id: "replace" as const,
        label: translate("settings.integrations.tabs.replace"),
      }]
      : []),
    {
      id: "providers",
      label: translate("settings.integrations.tabs.providers"),
    },
    { id: "storage", label: translate("settings.integrations.tabs.storage") },
  ];
  const registrationState = view === "loading" && offline ? "offline" : view;
  return (
    <PageFrame
      data-page="installation-integrations"
      data-testid="installation-integrations"
    >
      <div
        aria-busy={registrationState === "loading" || undefined}
        className="flex min-w-0 flex-col gap-6"
        data-state={registrationState}
        data-ui-component="integrationAppRegistration"
      >
        <PageTitle
          subtitle={translate("settings.integrations.description")}
          title={translate("settings.integrations.title")}
        />
        {view === "loading"
          ? (
            <LoadingArea page>
              <Notice aria-busy="true" tone="information">
                {translate("settings.integrations.loading")}
              </Notice>
            </LoadingArea>
          )
          : null}
        {view === "forbidden"
          ? (
            <Notice tone="information">
              {translate("settings.integrations.forbidden")}
            </Notice>
          )
          : null}
        {view === "error"
          ? (
            <Notice
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={onReload}
                  type="button"
                >
                  {translate("settings.integrations.retry")}
                </Button>
              }
              tone="error"
            >
              {translate("settings.integrations.loadError")}
            </Notice>
          )
          : null}
        {outcome === "registered" && view === "registered"
          ? (
            <Notice
              action={<DismissButton onDismiss={onDismissOutcome} />}
              tone="success"
            >
              {translate("settings.integrations.outcome.registered")}
            </Notice>
          )
          : null}
        {failed && view !== "loading" && view !== "forbidden" &&
            view !== "error"
          ? (
            <Notice
              action={
                <>
                  {failed.retry && canCreate
                    ? (
                      <Button
                        className="pointer-coarse:h-11"
                        disabled={busy || !appNameValid}
                        onClick={onCreate}
                        type="button"
                      >
                        {translate("settings.integrations.outcome.retry")}
                      </Button>
                    )
                    : null}
                  <DismissButton onDismiss={onDismissOutcome} />
                </>
              }
              tone={failed.tone}
            >
              {failed.title ? `${translate(failed.title)} ` : ""}
              {translate(failed.body)}
            </Notice>
          )
          : null}
        {createStatus === "handoff"
          ? (
            <Notice tone="information">
              {translate("settings.integrations.handoff")}
            </Notice>
          )
          : null}
        {existingApp.status === "saved"
          ? (
            <Notice tone="success">
              {translate("settings.integrations.existing.saved")}
            </Notice>
          )
          : null}
        {tabbed
          ? (
            <Tabs
              onValueChange={(id) => {
                const next = parseIntegrationsTab(id);
                if (next) onTab(next);
              }}
              value={active}
            >
              <TabsList
                aria-label={translate("settings.integrations.tabs.label")}
                className="h-auto max-w-full justify-start overflow-x-auto overflow-y-hidden pb-2"
                variant="line"
              >
                {tabs.map((item) => (
                  <TabsTrigger
                    className="flex-none border-transparent shadow-none transition-colors after:transition-none focus-visible:border-transparent focus-visible:outline-none data-active:border-transparent data-active:bg-transparent data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"
                    key={item.id}
                    value={item.id}
                  >
                    {item.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {tabs.map((item) => (
                <TabsContent forceMount key={item.id} value={item.id} />
              ))}
            </Tabs>
          )
          : null}
        {showGithub && view === "unregistered"
          ? (
            <>
              <Panel title={githubHeading}>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="m-0 text-sm font-medium">
                    {translate("settings.integrations.unregistered.title")}
                  </p>
                  <p className="m-0 text-sm text-muted-foreground">
                    {translate(
                      "settings.integrations.unregistered.description",
                    )}
                  </p>
                </div>
                {createForm}
              </Panel>
              <Panel>
                <Collapsible>
                  <CollapsibleTrigger className="group flex w-full min-w-0 items-center justify-between gap-2 rounded-md py-1 text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
                    <span>
                      {translate("settings.integrations.existing.heading")}
                    </span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-180"
                    />
                  </CollapsibleTrigger>
                  <CollapsibleContent className="pt-4">
                    <ExistingGitHubAppForm
                      heading={false}
                      mode="register"
                      onChange={existingApp.onChange}
                      onSubmit={existingApp.onSubmit}
                      status={existingApp.status}
                      stored={null}
                      values={existingApp.values}
                    />
                  </CollapsibleContent>
                </Collapsible>
              </Panel>
            </>
          )
          : null}
        {showGithub && view === "registered" && app
          ? (
            <>
              {active === "app"
                ? (
                  <>
                    <Panel title={githubHeading}>
                      <DetailList>
                        <DetailItem
                          title={translate(
                            "settings.integrations.registered.name",
                          )}
                        >
                          {app.name}
                        </DetailItem>
                        <DetailItem
                          title={translate(
                            "settings.integrations.registered.id",
                          )}
                        >
                          {String(app.appId)}
                        </DetailItem>
                        <DetailItem
                          title={translate(
                            "settings.integrations.registered.slug",
                          )}
                        >
                          {app.slug}
                        </DetailItem>
                        <DetailItem
                          title={translate(
                            "settings.integrations.registered.owner",
                          )}
                        >
                          {translate(
                            "settings.integrations.registered.ownerType",
                            {
                              login: app.ownerLogin,
                              type: ownerType(app.ownerType),
                            },
                          )}
                        </DetailItem>
                        <DetailItem
                          title={translate(
                            "settings.integrations.whoCanInstall",
                          )}
                        >
                          <span className="flex min-w-0 flex-col gap-1">
                            <span>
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
                            </span>
                            {app.public === true ? null : (
                              <span>
                                <InlineLink
                                  href={appAdvancedSettingsUrl(app)}
                                  rel="noreferrer"
                                  target="_blank"
                                >
                                  {translate(
                                    "settings.integrations.whoCanInstall.change",
                                  )}
                                  {NEW_TAB_HINT}
                                </InlineLink>
                              </span>
                            )}
                          </span>
                        </DetailItem>
                        {app.registeredAt
                          ? (
                            <DetailItem
                              title={translate(
                                "settings.integrations.registered.registeredAt",
                              )}
                            >
                              {date(app.registeredAt)}
                            </DetailItem>
                          )
                          : null}
                      </DetailList>
                    </Panel>
                    <Panel
                      title={translate(
                        "settings.integrations.permissions.heading",
                      )}
                    >
                      {app.permissions.length === 0
                        ? (
                          <p className="m-0 text-sm text-muted-foreground">
                            {translate(
                              "settings.integrations.permissions.empty",
                            )}
                          </p>
                        )
                        : (
                          <ul
                            aria-label={translate(
                              "settings.integrations.permissions.label",
                            )}
                            className="m-0 flex min-w-0 list-none flex-col divide-y p-0"
                          >
                            {app.permissions.map(([name, level]) => (
                              <li
                                className="flex min-w-0 items-center justify-between gap-4 py-2 text-sm first:pt-0 last:pb-0"
                                key={name}
                              >
                                <span className="min-w-0 font-medium break-words">
                                  {name}
                                </span>
                                <span className="shrink-0 text-muted-foreground">
                                  {level === "read" || level === "write" ||
                                      level === "admin"
                                    ? translate(
                                      `settings.integrations.permission.${level}`,
                                    )
                                    : level}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      <p className="m-0 text-sm text-muted-foreground">
                        {translate("settings.integrations.secrets.note")}
                      </p>
                    </Panel>
                  </>
                )
                : (
                  <Panel title={githubHeading}>
                    <ExistingGitHubAppForm
                      mode="replace"
                      onChange={existingApp.onChange}
                      onSubmit={existingApp.onSubmit}
                      status={existingApp.status}
                      stored={app.secrets}
                      values={existingApp.values}
                    />
                  </Panel>
                )}
            </>
          )
          : null}
        {tabbed && active === "providers" ? providerCredentials : null}
        {tabbed && active === "storage" ? storage : null}
        {handoff
          ? (
            <ManifestHandoffForm
              action={handoff.registrationUrl}
              data-testid="github-manifest-handoff"
              fields={{ manifest: handoff.manifest, state: handoff.state }}
            />
          )
          : null}
      </div>
      {tabbed ? null : (
        <>
          {providerCredentials}
          {storage}
        </>
      )}
    </PageFrame>
  );
}
