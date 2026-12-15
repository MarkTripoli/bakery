import { useNavigate } from "@tanstack/react-router";
import { ShieldOffIcon } from "lucide-react";
import type { MessageKey } from "@bakery/i18n";
import { NothingHereState } from "@/components/states";
import { TWO_FACTOR_SETUP_PATH } from "../../app/auth-paths.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function TwoFactorOff(
  { reason, testId }: { readonly reason: MessageKey; readonly testId: string },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <NothingHereState
      action={{
        label: translate("auth.settings.twoFactor.off.setUp"),
        onClick: () => void navigate({ to: TWO_FACTOR_SETUP_PATH }),
      }}
      data-testid={testId}
      description={translate(reason)}
      icon={<ShieldOffIcon aria-hidden="true" />}
      title={translate("auth.settings.twoFactor.off.title")}
    />
  );
}
