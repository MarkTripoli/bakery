import { useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
    <Dialog onOpenChange={(open) => !open && stay()} open={asking}>
      <DialogContent
        className="font-sans"
        data-slot="leave-dialog"
        role="alertdialog"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            {translate("shell.leave.title")}
          </DialogTitle>
          <DialogDescription>{translate("shell.leave.body")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            className="pointer-coarse:h-11"
            onClick={stay}
            type="button"
            variant="outline"
          >
            {translate("shell.leave.stay")}
          </Button>
          <Button
            className="pointer-coarse:h-11"
            onClick={leave}
            type="button"
            variant="destructive"
          >
            {translate("shell.leave.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
