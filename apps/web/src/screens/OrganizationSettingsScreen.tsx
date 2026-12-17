import { CircleAlertIcon, CircleCheckIcon, FileTextIcon } from "lucide-react";
import { Combobox } from "@/components/ui/combobox";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ORGANIZATIONS_PATH } from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

export const ORGANIZATION_LOCALE_FIELD_ID = "organization-default-locale";

export type OrganizationLocaleOption = {
  readonly value: string;
  readonly label: string;
};

export type OrganizationSettingsScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly organizationName: string;
  readonly canEdit: boolean;
  readonly localeOptions: readonly OrganizationLocaleOption[];
  readonly savedLocale: string;
  readonly draftLocale: string;
  readonly availability: {
    readonly signups: boolean;
    readonly organizationCreation: boolean;
  } | null;
  readonly saved: boolean;
  readonly saveFailed: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function OrganizationSettingsScreen(
  {
    async,
    availability,
    canEdit,
    draftLocale,
    localeOptions,
    onDraftChange,
    onRefresh,
    onReload,
    onRetry,
    onSave,
    organizationName,
    pending,
    saveFailed,
    saved,
    savedLocale,
  }: OrganizationSettingsScreenProps,
) {
  const { translate } = useI18n();
  const offline = useOffline();
  const savedLabel =
    localeOptions.find((option) => option.value === savedLocale)?.label ??
      savedLocale;
  return (
    <PageFrame data-testid="organization-settings">
      <PageTitle
        subtitle={organizationName === ""
          ? translate("organizationSettings.description")
          : `${organizationName} · ${
            translate("organizationSettings.description")
          }`}
        title={translate("organizationSettings.title")}
      />
      <Panel title={translate("organizationSettings.language.heading")}>
        <SecurityAsyncBoundary
          card
          emptyAction={
            <RouterLink to={ORGANIZATIONS_PATH}>
              {translate("core.actions.switchOrganization")}
            </RouterLink>
          }
          emptyDescription={translate("organizationSettings.empty.description")}
          emptyTitle={translate("organizationSettings.empty.title")}
          kind={async}
          onRefresh={onRefresh}
          onReload={onReload}
          onRetry={onRetry}
        >
          {canEdit
            ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  onSave();
                }}
              >
                <div className="flex flex-col gap-4">
                  {saved
                    ? (
                      <Notice tone="success">
                        {translate("organizationSettings.language.saved")}
                      </Notice>
                    )
                    : null}
                  {saveFailed
                    ? (
                      <Notice tone="error">
                        {translate("organizationSettings.language.saveError")}
                      </Notice>
                    )
                    : null}
                  <Combobox
                    id={ORGANIZATION_LOCALE_FIELD_ID}
                    label={translate("organizationSettings.language.label")}
                    labelHidden
                    name="default-locale"
                    onChange={(event) =>
                      onDraftChange(event.currentTarget.value)}
                    options={[...localeOptions]}
                    value={draftLocale}
                  />
                  <p className="m-0 text-sm text-muted-foreground">
                    {translate("organizationSettings.language.hint")}
                  </p>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <BusyButton
                      disabled={isDisconnected(async) ||
                        draftLocale === savedLocale}
                      busy={pending}
                      type="submit"
                    >
                      {translate(
                        pending
                          ? "auth.common.pendingAction"
                          : "organizationSettings.language.save",
                      )}
                    </BusyButton>
                  </div>
                </div>
              </form>
            )
            : (
              <DescriptionList>
                <DescriptionItem
                  data-testid="organization-locale-readonly"
                  description={translate(
                    "organizationSettings.language.readOnlyHint",
                  )}
                  icon={<FileTextIcon aria-hidden="true" className="size-5" />}
                  title={savedLabel}
                />
              </DescriptionList>
            )}
        </SecurityAsyncBoundary>
      </Panel>
      <Panel
        description={translate("features.description")}
        title={translate("features.heading")}
      >
        {offline && availability === null
          ? <OfflineRead />
          : (
            <DescriptionList data-testid="feature-availability">
              <FeatureRow
                available={availability?.signups ?? null}
                availableKey="features.signups.available"
                pausedKey="features.signups.paused"
                titleKey="features.signups.title"
              />
              <FeatureRow
                available={availability?.organizationCreation ?? null}
                availableKey="features.organizationCreation.available"
                pausedKey="features.organizationCreation.paused"
                titleKey="features.organizationCreation.title"
              />
            </DescriptionList>
          )}
      </Panel>
    </PageFrame>
  );
}

function FeatureRow(
  { available, availableKey, pausedKey, titleKey }: {
    readonly available: boolean | null;
    readonly availableKey:
      | "features.signups.available"
      | "features.organizationCreation.available";
    readonly pausedKey:
      | "features.signups.paused"
      | "features.organizationCreation.paused";
    readonly titleKey:
      | "features.signups.title"
      | "features.organizationCreation.title";
  },
) {
  const { translate } = useI18n();
  if (available === null) {
    return <Skeleton className="h-12 w-full" />;
  }
  return (
    <DescriptionItem
      action={
        <ToneBadge tone={available ? "success" : "neutral"}>
          {translate(available ? "features.available" : "features.paused")}
        </ToneBadge>
      }
      description={translate(available ? availableKey : pausedKey)}
      icon={available
        ? <CircleCheckIcon aria-hidden="true" className="size-5" />
        : <CircleAlertIcon aria-hidden="true" className="size-5" />}
      title={translate(titleKey)}
    />
  );
}
