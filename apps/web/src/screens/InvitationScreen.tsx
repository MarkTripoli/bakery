import type { MessageKey } from "@bakery/i18n";
import { AuthButton, AuthLink } from "../components/auth/auth-controls.tsx";
import {
  AuthFooter,
  AuthFrame,
  AuthHeading,
  AuthNotice,
} from "../components/auth/auth-frame.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type InvitationSubjectSummary,
  useInvitationLead,
} from "./invitation-lead.ts";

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
  const lead = useInvitationLead();

  if (props.state === "revoked" || props.state === "declined") {
    return (
      <AuthFrame>
        <AuthHeading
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
        <AuthButton
          data-testid="invitation-back-to-sign-in"
          onClick={props.onBackToSignIn}
        >
          {translate("auth.invitation.backToSignIn")}
        </AuthButton>
      </AuthFrame>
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
      <AuthFrame>
        <AuthHeading
          data-testid="invitation-joined"
          description={translate("auth.invitation.roleSummary", {
            role: props.role,
          })}
          title={translate("auth.invitation.joined", {
            organization: organizationName,
          })}
        />
        <AuthButton
          data-testid="invitation-open-organization"
          onClick={onOpenOrganization}
        >
          {translate("auth.invitation.openOrganization", {
            organization: organizationName,
          })}
        </AuthButton>
      </AuthFrame>
    );
  }

  if (state === "wrong-account" || state === "accepted") {
    return (
      <AuthFrame>
        <AuthHeading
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
            <AuthButton
              data-testid="invitation-switch-account"
              onClick={onSwitchAccount}
            >
              {translate("auth.invitation.switchAccount")}
            </AuthButton>
          )
          : (
            <AuthButton
              data-testid="invitation-open-organization"
              onClick={onOpenOrganization}
            >
              {translate("auth.invitation.openOrganization", {
                organization: organizationName,
              })}
            </AuthButton>
          )}
      </AuthFrame>
    );
  }

  const busy = pendingAction !== null;
  return (
    <AuthFrame>
      <AuthHeading
        data-testid={`invitation-${state}`}
        description={lead.invitedEmail(props)}
        title={translate("auth.invitation.title", {
          organization: organizationName,
        })}
      />
      {failure
        ? <AuthNotice tone="error">{translate(failure)}</AuthNotice>
        : null}
      {state === "authenticated"
        ? (
          <AuthButton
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
          </AuthButton>
        )
        : (
          <AuthButton
            data-testid="invitation-create-account"
            onClick={onCreateAccount}
          >
            {translate("auth.invitation.createYourAccount")}
          </AuthButton>
        )}
      <AuthFooter>
        {state === "authenticated" ? null : (
          <AuthLink
            href={signInHref}
            onClick={(event) => {
              event.preventDefault();
              onSignIn();
            }}
            standalone
          >
            {translate("auth.invitation.alreadyHaveAccount")}
          </AuthLink>
        )}
        <AuthLink
          aria-disabled={busy || undefined}
          data-testid="invitation-decline"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            if (!busy) onDecline();
          }}
          standalone
        >
          {translate(
            pendingAction === "decline"
              ? "auth.common.pendingAction"
              : "auth.invitation.decline",
          )}
        </AuthLink>
      </AuthFooter>
    </AuthFrame>
  );
}
