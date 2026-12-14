import { AuthLink } from "../components/auth/auth-controls.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type InvitationSubjectSummary,
  useInvitationLead,
} from "./invitation-lead.ts";
import type { SignInScreenProps } from "./SignInScreen.tsx";

export function useInvitationSignInProps(
  { invitation, registerHref }: {
    readonly invitation: InvitationSubjectSummary | null;
    readonly registerHref: string;
  },
): Pick<
  SignInScreenProps,
  | "descriptionText"
  | "emailReadOnly"
  | "footer"
  | "submitLabel"
  | "title"
  | "titleParams"
  | "variant"
> {
  const { translate } = useI18n();
  const lead = useInvitationLead();
  return {
    descriptionText: invitation === null
      ? undefined
      : lead.invitedYou(invitation),
    emailReadOnly: true,
    footer: (
      <AuthLink href={registerHref}>
        {translate("auth.invitationSignIn.needAccount")}
      </AuthLink>
    ),
    submitLabel: "auth.invitationSignIn.submit",
    title: "auth.invitation.signInTitle",
    titleParams: {
      organization: invitation?.organizationName ?? "",
    },
    variant: "context",
  };
}
