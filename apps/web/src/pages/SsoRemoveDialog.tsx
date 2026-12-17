import { LoadingButton } from "@/components/loading-button";
import { ConfirmDialog, Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import type { MessageKey } from "@bakery/i18n";
import type { SsoOverview, SsoProvider } from "../api/sso.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type RemovalSituation =
  | "notRequired"
  | "otherRemains"
  | "onlyVerified"
  | "neverVerified";

export function removalSituation(
  overview: SsoOverview,
  provider: SsoProvider,
): RemovalSituation {
  if (!provider.domainVerified) return "neverVerified";
  if (!overview.enforce) return "notRequired";
  const another = overview.providers.some((other) =>
    other.providerId !== provider.providerId && other.domainVerified
  );
  return another ? "otherRemains" : "onlyVerified";
}

export type RemovalProblem = "failed" | "outOfDate";

type Line = {
  readonly key: MessageKey;
  readonly values?: Record<string, string>;
};

function linesFor(
  situation: RemovalSituation,
  provider: SsoProvider,
): readonly Line[] {
  const domain = { domain: provider.domain };
  switch (situation) {
    case "notRequired":
      return [
        { key: "settings.sso.provider.delete.line.stayMembers" },
        { key: "settings.sso.provider.delete.line.passwordOrPasskey" },
        { key: "settings.sso.provider.delete.line.sessions" },
        {
          key: "settings.sso.provider.delete.line.verification",
          values: domain,
        },
      ];
    case "otherRemains":
      return [
        { key: "settings.sso.provider.delete.line.stayMembers" },
        {
          key: "settings.sso.provider.delete.line.stillRequired",
          values: domain,
        },
        { key: "settings.sso.provider.delete.line.sessions" },
        {
          key: "settings.sso.provider.delete.line.verification",
          values: domain,
        },
      ];
    case "onlyVerified":
      return [
        { key: "settings.sso.provider.delete.line.stayMembers" },
        { key: "settings.sso.provider.delete.line.passwordOrPasskey" },
        { key: "settings.sso.provider.delete.line.sessions" },
        {
          key: "settings.sso.provider.delete.line.verification",
          values: domain,
        },
      ];
    case "neverVerified":
      return [{
        key: "settings.sso.provider.delete.line.neverOn",
        values: { name: provider.providerId },
      }];
  }
}

export function SsoRemoveDialog(
  { busy, onCancel, onConfirm, problem, provider, situation }: {
    readonly busy: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
    readonly problem: RemovalProblem | null;
    readonly provider: SsoProvider;
    readonly situation: RemovalSituation;
  },
) {
  const { translate } = useI18n();
  const stopsRequiring = situation === "onlyVerified";
  const name = { name: provider.providerId };
  return (
    <ConfirmDialog
      open
      busy={busy}
      data-testid="sso-remove-dialog"
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      title={translate(
        stopsRequiring
          ? "settings.sso.provider.delete.titleStopRequiring"
          : "settings.sso.provider.delete.title",
        name,
      )}
      cancelAction={
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          {translate("settings.sso.dialog.cancel")}
        </Button>
      }
      confirmAction={
        <LoadingButton
          type="button"
          variant="destructive"
          loading={busy}
          onClick={onConfirm}
        >
          {translate(
            stopsRequiring
              ? "settings.sso.provider.delete.confirmStopRequiring"
              : "settings.sso.provider.delete.confirm",
          )}
        </LoadingButton>
      }
    >
      <div className="flex flex-col gap-3" data-situation={situation}>
        {problem
          ? (
            <Notice tone="error" data-testid="sso-remove-problem">
              {translate(
                problem === "outOfDate"
                  ? "settings.sso.provider.delete.outOfDate"
                  : "settings.sso.provider.delete.failed",
                name,
              )}
            </Notice>
          )
          : null}
        {stopsRequiring
          ? (
            <Notice tone="warning">
              <strong>
                {translate("settings.sso.provider.delete.onlyProvider.title")}
              </strong>{" "}
              {translate("settings.sso.provider.delete.onlyProvider.body")}
            </Notice>
          )
          : null}
        {situation === "neverVerified" ? null : (
          <p className="text-foreground">
            {translate("settings.sso.provider.delete.body", {
              domain: provider.domain,
            })}
          </p>
        )}
        {linesFor(situation, provider).map((line) => (
          <p className="text-foreground" key={line.key}>
            {translate(line.key, line.values)}
          </p>
        ))}
        <p>
          {translate(
            stopsRequiring
              ? "settings.sso.provider.delete.auditBoth"
              : "settings.sso.provider.delete.audit",
          )}
        </p>
      </div>
    </ConfirmDialog>
  );
}
