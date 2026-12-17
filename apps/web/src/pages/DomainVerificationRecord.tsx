import { LoadingButton } from "@/components/loading-button";
import { DataText, Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { CopyValueButton } from "./CopyValueButton.tsx";
import { OfflineRead, useOffline } from "../shell/offline-read.tsx";

export function verificationHost(
  provider: Readonly<{ providerId: string; domain: string }>,
): string {
  return `_bakery-verify-${provider.providerId}.${provider.domain}`;
}

export function DomainVerificationRecord(
  { provider, token, checking, checkFailed, onCheck, testId }: Readonly<{
    provider: Readonly<{ providerId: string; domain: string }>;
    token: string | undefined;
    checking: boolean;
    checkFailed: boolean;
    onCheck: () => void;
    testId?: string;
  }>,
) {
  const { translate } = useI18n();
  const offline = useOffline();
  const host = verificationHost(provider);
  const checkLabel = translate("settings.sso.verify.checkLabel", {
    name: provider.providerId,
  });
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <p className="m-0 text-sm text-muted-foreground">
        {translate("settings.sso.verify.help", { domain: provider.domain })}
      </p>
      <DescriptionList labels="quiet">
        <DescriptionItem
          action={
            <CopyValueButton
              label={translate("settings.sso.verify.copyType")}
              value="TXT"
            />
          }
          actionPlacement="below"
          description={<DataText>TXT</DataText>}
          title={translate("settings.sso.verify.type")}
        />
        <DescriptionItem
          action={
            <CopyValueButton
              label={translate("settings.sso.verify.copyHost")}
              value={host}
            />
          }
          actionPlacement="below"
          description={
            <DataText data-testid="sso-txt-host">
              {host}
            </DataText>
          }
          title={translate("settings.sso.verify.host")}
        />
        <DescriptionItem
          action={token
            ? (
              <CopyValueButton
                label={translate("settings.sso.verify.copyValue")}
                value={token}
              />
            )
            : undefined}
          actionPlacement="below"
          description={offline && token === undefined
            ? <OfflineRead />
            : (
              <DataText data-testid="sso-txt-value">
                {token ?? "…"}
              </DataText>
            )}
          title={translate("settings.sso.verify.value")}
        />
      </DescriptionList>
      {checkFailed && !checking
        ? (
          <Notice
            action={
              <Button
                aria-label={translate("settings.sso.verify.checkAgainLabel", {
                  name: provider.providerId,
                })}
                type="button"
                variant="outline"
                onClick={onCheck}
              >
                {translate("settings.sso.verify.checkAgain")}
              </Button>
            }
            data-testid="sso-check-failed"
            role="status"
            tone="warning"
          >
            {translate("settings.sso.verify.pending")}
          </Notice>
        )
        : (
          <div className="flex flex-wrap items-center gap-2">
            <LoadingButton
              aria-label={checkLabel}
              loading={checking}
              type="button"
              variant="outline"
              onClick={onCheck}
            >
              {translate("settings.sso.verify.check")}
            </LoadingButton>
          </div>
        )}
    </div>
  );
}
