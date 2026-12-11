import type { MessageKey } from "@bakery/i18n";
import type { useI18n } from "../../i18n/I18nProvider.tsx";

export const TOKEN_SCOPES = [
  "bakery:read",
  "bakery:operate",
  "bakery:admin",
] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const TOKEN_DAYS = [30, 90, 365] as const;

export const TOKEN_SCOPE_KEYS: Readonly<Record<TokenScope, MessageKey>> = {
  "bakery:read": "settings.orgAccess.tokenScope.read",
  "bakery:operate": "settings.orgAccess.tokenScope.operate",
  "bakery:admin": "settings.orgAccess.tokenScope.admin",
};

export const TOKEN_SCOPE_HINT_KEYS: Readonly<Record<TokenScope, MessageKey>> = {
  "bakery:read": "settings.orgAccess.tokenScope.readHint",
  "bakery:operate": "settings.orgAccess.tokenScope.operateHint",
  "bakery:admin": "settings.orgAccess.tokenScope.adminHint",
};

export const isTokenScope = (value: string): value is TokenScope =>
  (TOKEN_SCOPES as readonly string[]).includes(value);

export function tokenScopesLabel(
  translate: ReturnType<typeof useI18n>["translate"],
  scopes: readonly string[],
): string {
  return scopes.map((scope) =>
    isTokenScope(scope) ? translate(TOKEN_SCOPE_KEYS[scope]) : scope
  ).join(", ");
}
