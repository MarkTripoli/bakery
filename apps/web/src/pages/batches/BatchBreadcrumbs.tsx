import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ShellSlot } from "../../shell/shell-slots.tsx";

export function BatchBreadcrumbs({ current }: { current?: string }) {
  const { translate } = useI18n();
  return (
    <ShellSlot name="breadcrumbs">
      <UI.Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb" as never)}
        items={[
          { label: translate("tasks.tabs.tasks" as never), href: "/tasks" },
          { label: translate("issues.title" as never), href: "/tasks/issues" },
          current === undefined
            ? { label: translate("batches.title" as never) }
            : {
              label: translate("batches.title" as never),
              href: "/tasks/issues/batches",
            },
          ...(current === undefined ? [] : [{ label: current }]),
        ]}
      />
    </ShellSlot>
  );
}
