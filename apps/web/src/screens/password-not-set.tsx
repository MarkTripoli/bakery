import { Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function PasswordNotSetNotice(
  { onSignOutThenSignIn }: { readonly onSignOutThenSignIn: () => void },
) {
  const { translate } = useI18n();
  return (
    <>
      <Notice tone="warning">
        {translate("settings.passwordNotSet.notice")}
      </Notice>
      <div>
        <Button
          className="pointer-coarse:h-11"
          onClick={onSignOutThenSignIn}
          variant="outline"
        >
          {translate("settings.passwordNotSet.action")}
        </Button>
      </div>
    </>
  );
}
