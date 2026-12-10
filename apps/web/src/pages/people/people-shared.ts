import type { MessageKey } from "@bakery/i18n";

export const PAGE_LIMIT = 100;
export const MAX_EMAIL_LENGTH = 254;
export const ROLES = ["admin", "developer", "viewer", "guest"] as const;
export type Role = (typeof ROLES)[number];
export const BINDING_ROLES = ["viewer", "developer"] as const;
export type BindingRole = (typeof BINDING_ROLES)[number];
export const SCOPE_TYPES = ["application", "repository"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export const ROLE_KEYS: Readonly<Record<Role, MessageKey>> = {
  admin: "access.role.admin",
  developer: "access.role.developer",
  viewer: "access.role.viewer",
  guest: "access.role.guest",
};

export const SCOPE_TYPE_KEYS: Readonly<Record<ScopeType, MessageKey>> = {
  application: "settings.orgAccess.scope.application",
  repository: "settings.orgAccess.scope.repository",
};

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export type Notice = {
  readonly tone: "success" | "error" | "warning";
  readonly text: string;
};
