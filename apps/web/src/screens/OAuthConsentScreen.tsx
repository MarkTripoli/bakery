import type { MessageKey } from "@bakery/i18n";
import { Building2Icon, FileTextIcon, TerminalIcon } from "lucide-react";
import { scopeCopy } from "../app/connected-clients.ts";
import type { ConsentOrganization } from "../app/connected-clients.ts";
import {
  AuthButton,
  AuthSelectField,
} from "../components/auth/auth-controls.tsx";
import {
  AuthActions,
  AuthCapabilityList,
  AuthError,
  AuthFact,
  AuthFacts,
  AuthFrame,
  AuthHeading,
  AuthLoadingRows,
  AuthNotice,
  AuthText,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { isDisconnected } from "./security-async.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

/**
 * Which V-0 `consent` artboard the screen shows. `default` asks; the other
 * three are the dead ends after the person (or the clock) decided.
 */
export type OAuthConsentState = "default" | "denied" | "success" | "expired";

/** The async states a consent request can be in; it has no draft to keep. */
export type OAuthConsentAsync =
  | "loading"
  | "error"
  | "forbidden"
  | "offline"
  | "reconnecting";

export type OAuthConsentScreenProps = {
  readonly state: OAuthConsentState;
  readonly async: OAuthConsentAsync | null;
  readonly clientName: string;
  /** Organizations the person may bind this grant to. */
  readonly organizations: readonly ConsentOrganization[];
  readonly selectedOrganizationId: string;
  /** Scopes the client asks for; ones the screen cannot word are not shown. */
  readonly scopes: readonly string[];
  /** A choice is being recorded. */
  readonly pending: boolean;
  /** Recording the last choice failed and may be retried. */
  readonly failed: boolean;
  readonly onSelectOrganization: (organizationId: string) => void;
  readonly onDeny: () => void;
  readonly onAllow: () => void;
  readonly onRetry: () => void;
  /** Dead-end action: back to the account security hub. */
  readonly onReturnToAccount: () => void;
  /** Dead-end action after a grant: the connected clients list. */
  readonly onReviewClients: () => void;
};

const ROLE_KEY: Readonly<Record<ConsentOrganization["role"], MessageKey>> = {
  admin: "auth.invitation.role.Admin",
  developer: "auth.invitation.role.Developer",
  viewer: "auth.invitation.role.Viewer",
  guest: "auth.invitation.role.Guest",
};

export function OAuthConsentScreen(props: OAuthConsentScreenProps) {
  const { translate } = useI18n();
  const {
    async,
    clientName,
    failed,
    onAllow,
    onDeny,
    onRetry,
    onReturnToAccount,
    onReviewClients,
    onSelectOrganization,
    organizations,
    pending,
    scopes,
    selectedOrganizationId,
    state,
  } = props;
  const selected = organizations.find((organization) =>
    organization.id === selectedOrganizationId
  );
  const organizationName = selected?.name ?? "";
  const refused = async === "forbidden";

  const context = (
    <AuthFacts
      description={translate("auth.consent.contextDescription")}
      title={translate("auth.consent.contextTitle")}
    >
      {refused ? null : (
        <>
          <AuthFact
            caption={translate("auth.consent.clientCaption")}
            icon={TerminalIcon}
            title={clientName}
          />
          {organizationName === "" ? null : (
            <AuthFact
              caption={translate("auth.consent.organizationCaption")}
              icon={Building2Icon}
              title={organizationName}
            />
          )}
        </>
      )}
    </AuthFacts>
  );
  const revokeHint = <AuthText>{translate("auth.consent.revokeHint")}
  </AuthText>;

  if (state !== "default") {
    return (
      <AuthFrame>
        <AuthHeading
          data-testid={`consent-${state}`}
          description={translate(
            state === "denied"
              ? "auth.consent.denied.description"
              : state === "success"
              ? "auth.consent.success.description"
              : "auth.consent.expired.description",
            { client: clientName, organization: organizationName },
          )}
          title={translate(
            state === "denied"
              ? "auth.consent.denied.title"
              : state === "success"
              ? "auth.consent.success.title"
              : "auth.consent.expired.title",
          )}
        />
        {context}
        <AuthButton
          data-testid={`consent-${state}-action`}
          onClick={state === "success" ? onReviewClients : onReturnToAccount}
          type="button"
          variant="outline"
        >
          {translate(
            state === "success"
              ? "auth.consent.reviewClients"
              : "auth.consent.returnToAccount",
          )}
        </AuthButton>
        {revokeHint}
      </AuthFrame>
    );
  }

  const items = scopes.flatMap((scope) => {
    const copy = scopeCopy(scope);
    return copy === null ? [] : [{
      id: scope,
      icon: scope === "bakery:read" ? FileTextIcon : TerminalIcon,
      title: translate(copy.title),
      description: translate(copy.description),
    }];
  });
  const body = async === "loading"
    ? (
      <LoadingArea>
        <AuthLoadingRows
          data-testid="consent-loading"
          label={translate("settings.async.loading")}
        />
      </LoadingArea>
    )
    : async === "error"
    ? (
      <AuthError
        action={
          <AuthButton onClick={onRetry} type="button">
            {translate("core.actions.retry")}
          </AuthButton>
        }
        data-testid="consent-error"
        description={translate("settings.async.errorDescription")}
        title={translate("settings.async.errorTitle")}
      />
    )
    : async === "forbidden"
    ? (
      <AuthError
        data-testid="consent-forbidden"
        description={translate("settings.async.forbiddenDescription")}
        title={translate("settings.async.forbiddenTitle")}
      />
    )
    : (
      <>
        {async === "offline"
          ? (
            <AuthNotice data-testid="consent-offline" tone="warning">
              {translate("settings.async.offlineNotice")}
            </AuthNotice>
          )
          : async === "reconnecting"
          ? (
            <AuthNotice data-testid="consent-reconnecting" tone="information">
              {translate("settings.async.reconnectingNotice")}
            </AuthNotice>
          )
          : null}
        {failed
          ? (
            <AuthNotice tone="error">
              {translate("auth.consent.failed")}
            </AuthNotice>
          )
          : null}
        <AuthSelectField
          disabled={pending}
          hint={translate("auth.consent.organizationHint")}
          label={translate("auth.consent.organization")}
          name="organizationId"
          onChange={onSelectOrganization}
          options={organizations.map((organization) => ({
            label: translate("auth.consent.organizationOption", {
              organization: organization.name,
              role: translate(ROLE_KEY[organization.role]),
            }),
            value: organization.id,
          }))}
          value={selectedOrganizationId}
        />
        <AuthCapabilityList
          items={items}
          label={translate("auth.consent.scopesLabel")}
        />
        <AuthNotice tone="information">
          {translate("auth.consent.limits")}
        </AuthNotice>
        <AuthActions>
          <AuthButton
            data-testid="consent-deny"
            disabled={pending}
            onClick={onDeny}
            type="button"
            variant="outline"
          >
            {translate("auth.consent.deny")}
          </AuthButton>
          <AuthButton
            data-testid="consent-allow"
            disabled={isDisconnected(async) || selected === undefined}
            loading={pending}
            onClick={onAllow}
            type="button"
          >
            {pending
              ? translate("auth.common.pendingAction")
              : translate("auth.consent.allow")}
          </AuthButton>
        </AuthActions>
      </>
    );

  return (
    <AuthFrame>
      <AuthHeading
        data-testid="consent-request"
        description={refused
          ? translate("auth.consent.refusedDescription")
          : translate("auth.consent.description", { client: clientName })}
        title={translate("auth.consent.title")}
      />
      {context}
      {body}
      {revokeHint}
    </AuthFrame>
  );
}
