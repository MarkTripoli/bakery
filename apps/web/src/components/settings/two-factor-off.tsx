import { useNavigate } from "@tanstack/react-router";
import type { MessageKey } from "@bakery/i18n";
import { Button } from "@/components/ui/button";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
import { TWO_FACTOR_SETUP_PATH } from "../../app/auth-paths.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function TwoFactorOff(
  { reason, testId }: { readonly reason: MessageKey; readonly testId: string },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <SettingsContent data-testid={testId}>
      <PageHeader
        description={translate(reason)}
        flush
        title={translate("auth.settings.twoFactor.off.title")}
        variant="list"
      />
      <div>
        <Button
          onClick={() => void navigate({ to: TWO_FACTOR_SETUP_PATH })}
          size="sm"
          variant="outline"
        >
          {translate("auth.settings.twoFactor.off.setUp")}
        </Button>
      </div>
    </SettingsContent>
  );
}
