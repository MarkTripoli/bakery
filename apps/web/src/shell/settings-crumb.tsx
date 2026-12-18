import { ArrowLeftIcon } from "lucide-react";
import type { Crumb } from "@/components/shell/top-bar";
import { SETTINGS_HOME } from "./breadcrumb-paths.ts";

export function settingsCrumb(label: string): Crumb {
  return {
    href: SETTINGS_HOME,
    label: (
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <ArrowLeftIcon aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </span>
    ),
  };
}
