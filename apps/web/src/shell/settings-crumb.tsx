import * as UI from "@bakery/ui";
import { SETTINGS_HOME } from "./breadcrumb-paths.ts";

export function settingsCrumb(label: string): UI.Breadcrumb {
  return {
    href: SETTINGS_HOME,
    label: (
      <>
        <UI.IconGlyph name="back" size="small" /> {label}
      </>
    ),
  };
}
