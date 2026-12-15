import { AppToast } from "@/components/app-toast";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useMarkAllRead } from "./useMarkAllRead.ts";

export function MarkAllReadToast() {
  const { translate } = useI18n();
  const { dismissToast, toast, undo } = useMarkAllRead();
  if (toast === null) return null;
  return (
    <AppToast
      action={toast.undoBatchId === null ? undefined : {
        label: translate("notifications.undo"),
        onClick: () => void undo(),
      }}
      dismissLabel={translate("core.actions.dismiss")}
      message={toast.message}
      onDismiss={dismissToast}
      tone={toast.tone}
    />
  );
}
