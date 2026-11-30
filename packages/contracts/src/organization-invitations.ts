import { z } from "zod";

export const OrganizationInvitationConflictReasonSchema = z.enum([
  "already_invited",
  "already_member",
]).describe(
  "Why an organization refused to create an invitation with STATE_CONFLICT, carried as the problem's reason: already_invited when the address already has a pending, unexpired invitation to this organization, already_member when the address belongs to a current member.",
);
export type OrganizationInvitationConflictReason = z.output<
  typeof OrganizationInvitationConflictReasonSchema
>;
export const OrganizationInvitationConflictReason =
  OrganizationInvitationConflictReasonSchema.enum;
