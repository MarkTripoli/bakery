import { useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";
import * as UI from "@bakery/ui";
import { ORGANIZATIONS_PATH } from "../app/auth-paths.ts";
import { useUnsavedChangeCount } from "../app/unsaved-changes.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { OrganizationSwitch } from "./use-organization-switch.ts";

export function OrganizationSwitchGuard(
  { onAsk, switching }: {
    readonly onAsk?: () => void;
    readonly switching: OrganizationSwitch;
  },
) {
  const { translate } = useI18n();
  const unsaved = useUnsavedChangeCount();
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      unsaved > 0 && next.pathname === ORGANIZATIONS_PATH &&
      current.pathname !== ORGANIZATIONS_PATH,
    enableBeforeUnload: () => unsaved > 0,
    withResolver: true,
  });
  const asking = blocker.status === "blocked" || switching.asking;
  const stay = () => {
    switching.cancel();
    blocker.reset?.();
  };
  const leave = () => {
    if (switching.asking) switching.confirm();
    else blocker.proceed?.();
  };
  useEffect(() => {
    if (asking) onAsk?.();
  }, [asking, onAsk]);
  return (
    <UI.AlertDialog
      cancelAction={
        <UI.Button
          onClick={stay}
          type="button"
          variant="secondary"
        >
          {translate("shell.leave.stay")}
        </UI.Button>
      }
      confirmAction={
        <UI.Button
          onClick={leave}
          type="button"
          variant="destructive"
        >
          {translate("shell.leave.confirm")}
        </UI.Button>
      }
      onOpenChange={(open) => !open && stay()}
      open={asking}
      title={translate("shell.leave.title")}
      variant="destructive"
    >
      <UI.Text>{translate("shell.leave.body")}</UI.Text>
    </UI.AlertDialog>
  );
}
