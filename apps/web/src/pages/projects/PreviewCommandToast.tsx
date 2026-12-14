import { AppToast } from "@/components/app-toast";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function PreviewCommandToast(
  { message, onDismiss }: Readonly<{
    message: string | null;
    onDismiss: () => void;
  }>,
) {
  const { translate } = useI18n();
  if (message === null) return null;
  return (
    <AppToast
      data-testid="preview-command-toast"
      tone="success"
      message={message}
      dismissLabel={translate("library.memory.toast.dismiss")}
      onDismiss={onDismiss}
    />
  );
}
