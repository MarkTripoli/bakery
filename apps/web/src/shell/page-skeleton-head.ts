import type { MessageKey } from "@bakery/i18n";
import { settingsSectionKey } from "./ProductionSettingsNavigation.tsx";

export type PageSkeletonHead = Readonly<{
  frame: "page" | "settings";
  title: MessageKey;
  subtitle?: MessageKey;
  column?: "personal" | "preferences" | "default";
}>;

const LIST_HEADS: Readonly<Record<string, PageSkeletonHead>> = {
  "/machines": {
    frame: "page",
    title: "machines.title",
    subtitle: "machines.description",
  },
  "/issues": {
    frame: "page",
    title: "issues.title",
    subtitle: "issues.description",
  },
  "/projects": {
    frame: "page",
    title: "projects.list.title" as MessageKey,
    subtitle: "projects.list.description" as MessageKey,
  },
  "/files": {
    frame: "page",
    title: "files.title",
    subtitle: "files.description",
  },
  "/library": {
    frame: "page",
    title: "library.title",
    subtitle: "library.description",
  },
  "/delivery": {
    frame: "page",
    title: "delivery.title",
    subtitle: "delivery.description",
  },
};

const SETTINGS_HEADS: Readonly<Record<string, PageSkeletonHead>> = {
  "/settings/profile": {
    frame: "settings",
    title: "profile.title",
    subtitle: "profile.description",
    column: "personal",
  },
  "/settings/sessions": {
    frame: "settings",
    title: "auth.sessions.title",
    subtitle: "auth.settings.sessions.description",
  },
  "/settings/appearance": {
    frame: "settings",
    title: "preferences.title",
    subtitle: "preferences.description",
    column: "preferences",
  },
  "/settings/organization/integrations/clients": {
    frame: "settings",
    title: "auth.settings.clients.title",
    subtitle: "auth.settings.clients.description",
  },
};

export function pageSkeletonHeadFor(pathname: string): PageSkeletonHead | null {
  const path = pathname.replace(/\/+$/, "");
  const listed = LIST_HEADS[path] ?? SETTINGS_HEADS[path];
  if (listed !== undefined) return listed;
  const section = settingsSectionKey(path);
  return section === null ? null : { frame: "settings", title: section };
}
