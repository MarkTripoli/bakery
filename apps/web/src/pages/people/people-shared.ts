import type { MessageKey } from "@bakery/i18n";
import type { useI18n } from "../../i18n/I18nProvider.tsx";

type Translate = ReturnType<typeof useI18n>["translate"];

export const PAGE_LIMIT = 100;
export const MAX_EMAIL_LENGTH = 254;
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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

export const isRole = (value: string): value is Role =>
  (ROLES as readonly string[]).includes(value);
export const isBindingRole = (value: string): value is BindingRole =>
  (BINDING_ROLES as readonly string[]).includes(value);
export const isScopeType = (value: string): value is ScopeType =>
  (SCOPE_TYPES as readonly string[]).includes(value);

export function roleLabel(translate: Translate, role: string | null): string {
  if (role === null) return translate("settings.orgAccess.role.none");
  return isRole(role) ? translate(ROLE_KEYS[role]) : role;
}

export function scopeTypeLabel(translate: Translate, type: string): string {
  return isScopeType(type) ? translate(SCOPE_TYPE_KEYS[type]) : type;
}

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function dayFirstDateLocale(locale: string): string {
  return locale === "en" ? "en-GB" : locale;
}

export function bindingLine(
  translate: Translate,
  binding: {
    readonly scopeType: string;
    readonly scopeId: string;
    readonly roleKey: string;
  },
  resourceName: (type: string, id: string) => string,
): string {
  return [
    scopeTypeLabel(translate, binding.scopeType),
    roleLabel(translate, binding.roleKey),
    resourceName(binding.scopeType, binding.scopeId),
  ].join(" · ");
}

export type Notice = {
  readonly tone: "success" | "error" | "warning";
  readonly text: string;
};
