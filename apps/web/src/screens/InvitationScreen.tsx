import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useAuthEntryProps } from "./auth-brand.tsx";
import {
  type InvitationSubjectSummary,
  useInvitationLead,
} from "./invitation-lead.ts";

export type InvitationScreenState =
  | "default"
  | "authenticated"
  | "wrong-account"
  | "accepted"
  | "joined"
  | "declined"
  | "revoked";

type InvitationActions = {
  readonly onCreateAccount: () => void;
  readonly onSignIn: () => void;
  readonly signInHref: string;
  readonly onAccept: () => void;
  readonly onDecline: () => void;
  readonly onSwitchAccount: () => void;
  readonly onOpenOrganization: () => void;
  readonly onBackToSignIn: () => void;
};

type InvitationSubject = InvitationSubjectSummary & {
  readonly email: string;
  readonly pendingAction?: "accept" | "decline" | null;
  readonly failure?: MessageKey | null;
};

export type InvitationScreenProps =
  & InvitationActions
  & (
    | ({
      readonly state:
        | "default"
        | "authenticated"
        | "wrong-account"
        | "accepted"
        | "joined";
    } & InvitationSubject)
    | { readonly state: "declined"; readonly organizationName: string }
    | { readonly state: "revoked" }
  );

export function InvitationScreen(props: InvitationScreenProps) {
  const { translate } = useI18n();
  const entry = useAuthEntryProps();
  const lead = useInvitationLead();

  if (props.state === "revoked" || props.state === "declined") {
    return (
      <UI.AuthEntry {...entry}>
        <UI.AuthHeading
          data-testid={`invitation-${props.state}`}
          description={props.state === "revoked"
            ? translate("auth.invitation.revokedDescription")
            : translate("auth.invitation.declinedDescription", {
              organization: props.organizationName,
            })}
          title={translate(
            props.state === "revoked"
              ? "auth.invitation.revokedTitle"
              : "auth.invitation.declined",
          )}
        />
        <UI.Button
          data-testid="invitation-back-to-sign-in"
          onClick={props.onBackToSignIn}
        >
          {translate("auth.invitation.backToSignIn")}
        </UI.Button>
      </UI.AuthEntry>
    );
  }

  const {
    failure = null,
    onAccept,
    onCreateAccount,
    onDecline,
    onOpenOrganization,
    onSignIn,
    signInHref,
    onSwitchAccount,
    organizationName,
    pendingAction = null,
    state,
  } = props;

  if (state === "joined") {
    return (
      <UI.AuthEntry {...entry}>
        <UI.AuthHeading
          data-testid="invitation-joined"
          description={translate("auth.invitation.roleSummary", {
            role: props.role,
          })}
          title={translate("auth.invitation.joined", {
            organization: organizationName,
          })}
        />
        <UI.Button
          data-testid="invitation-open-organization"
          onClick={onOpenOrganization}
        >
          {translate("auth.invitation.openOrganization", {
            organization: organizationName,
          })}
        </UI.Button>
      </UI.AuthEntry>
    );
  }

  if (state === "wrong-account" || state === "accepted") {
    return (
      <UI.AuthEntry {...entry}>
        <UI.AuthHeading
          data-testid={`invitation-${state}`}
          description={translate(
            state === "wrong-account"
              ? "auth.invitation.wrongAccountDescription"
              : "auth.invitation.alreadyAcceptedDescription",
          )}
          title={state === "wrong-account"
            ? translate("auth.invitation.wrongAccountTitle")
            : translate("auth.invitation.accepted", {
              organization: organizationName,
            })}
        />
        {state === "wrong-account"
          ? (
            <UI.Button
              data-testid="invitation-switch-account"
              onClick={onSwitchAccount}
            >
              {translate("auth.invitation.switchAccount")}
            </UI.Button>
          )
          : (
            <UI.Button
              data-testid="invitation-open-organization"
              onClick={onOpenOrganization}
            >
              {translate("auth.invitation.openOrganization", {
                organization: organizationName,
              })}
            </UI.Button>
          )}
      </UI.AuthEntry>
    );
  }

  const busy = pendingAction !== null;
  return (
    <UI.AuthEntry {...entry}>
      <UI.AuthHeading
        data-testid={`invitation-${state}`}
        description={lead.invitedEmail(props)}
        title={translate("auth.invitation.title", {
          organization: organizationName,
        })}
      />
      {failure
        ? <UI.InlineNotice tone="error">{translate(failure)}</UI.InlineNotice>
        : null}
      {state === "authenticated"
        ? (
          <UI.Button
            data-testid="invitation-accept"
            disabled={busy}
            loading={pendingAction === "accept"}
            onClick={onAccept}
          >
            {translate(
              pendingAction === "accept"
                ? "auth.common.pendingAction"
                : "auth.invitation.accept",
            )}
          </UI.Button>
        )
        : (
          <UI.Button
            data-testid="invitation-create-account"
            onClick={onCreateAccount}
          >
            {translate("auth.invitation.createYourAccount")}
          </UI.Button>
        )}
      <UI.Stack gap="standard">
        {state === "authenticated" ? null : (
          <UI.Link
            href={signInHref}
            onClick={(event) => {
              event.preventDefault();
              onSignIn();
            }}
          >
            {translate("auth.invitation.alreadyHaveAccount")}
          </UI.Link>
        )}
        <UI.Link
          aria-disabled={busy || undefined}
          data-testid="invitation-decline"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            if (!busy) onDecline();
          }}
        >
          {translate(
            pendingAction === "decline"
              ? "auth.common.pendingAction"
              : "auth.invitation.decline",
          )}
        </UI.Link>
      </UI.Stack>
    </UI.AuthEntry>
  );
}
