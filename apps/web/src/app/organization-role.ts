import type { OrganizationAccess } from "../api/client.ts";

const ROLE_MESSAGE_KEY = {
  admin: "auth.invitation.role.Admin",
  developer: "auth.invitation.role.Developer",
  viewer: "auth.invitation.role.Viewer",
  guest: "auth.invitation.role.Guest",
} as const satisfies Record<NonNullable<OrganizationAccess["role"]>, string>;

export function roleMessageKey(role: OrganizationAccess["role"]) {
  if (role === null) return null;
  return ROLE_MESSAGE_KEY[role];
}
