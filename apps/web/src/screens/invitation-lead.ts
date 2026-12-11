import type { OrganizationRole } from "@bakery/contracts/contracts";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type InvitationSubjectSummary = {
  readonly organizationName: string;
  readonly inviterDisplayName: string | null;
  readonly role: OrganizationRole;
};

export function useInvitationLead(): {
  readonly invitedEmail: (
    subject: InvitationSubjectSummary & { readonly email: string },
  ) => string;
  readonly invitedYou: (subject: InvitationSubjectSummary) => string;
} {
  const { translate } = useI18n();
  const role = (subject: InvitationSubjectSummary) =>
    translate("auth.invitation.roleAs", { role: subject.role });
  return {
    invitedEmail: (subject) => {
      const values = {
        email: subject.email,
        role: role(subject),
        summary: translate("auth.invitation.roleSummary", {
          role: subject.role,
        }),
      };
      return subject.inviterDisplayName === null
        ? translate("auth.invitation.leadWithoutInviter", values)
        : translate("auth.invitation.lead", {
          ...values,
          inviter: subject.inviterDisplayName,
        });
    },
    invitedYou: (subject) =>
      subject.inviterDisplayName === null
        ? translate("auth.invitation.signInLeadWithoutInviter", {
          role: role(subject),
        })
        : translate("auth.invitation.signInLead", {
          inviter: subject.inviterDisplayName,
          role: role(subject),
        }),
  };
}
