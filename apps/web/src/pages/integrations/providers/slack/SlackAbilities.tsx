import { LoaderCircleIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { slackAbilities } from "./abilities.ts";

export type NotGrantedReason = {
  readonly canReconnect: boolean;
  readonly connecting: boolean;
  readonly onReconnect: () => void;
};

export function SlackAbilities(
  { scopeNames, reason }: {
    readonly scopeNames: readonly string[] | null;
    readonly reason: NotGrantedReason | null;
  },
) {
  const { translate, locale } = useI18n();
  if (scopeNames === null) {
    return (
      <p className="m-0 text-sm text-muted-foreground">
        {translate("integrations.slack.can.unknown")}
      </p>
    );
  }
  const { available, missing } = slackAbilities(scopeNames);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        {available.map((ability) => (
          <p className="m-0 text-sm" key={ability.sentence}>
            {translate(ability.sentence)}
          </p>
        ))}
      </div>
      {missing.length === 0 ? null : (
        <div
          className="flex flex-col gap-1"
          data-testid="abilities-not-available"
        >
          <p className="m-0 text-sm font-medium">
            {translate("integrations.slack.can.notAvailable")}
          </p>
          {missing.map((ability) => (
            <p
              className="m-0 flex items-center gap-1 text-sm text-muted-foreground"
              key={ability.sentence}
            >
              <XIcon
                aria-label={translate("integrations.slack.can.notAvailable")}
                className="size-3.5 shrink-0"
                role="img"
              />{" "}
              {translate(ability.sentence)}
            </p>
          ))}
          {reason === null
            ? null
            : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-sm text-muted-foreground">
                  {translate(
                    reason.canReconnect
                      ? "integrations.slack.can.notGrantedReconnect"
                      : "integrations.slack.can.notGrantedAdmin",
                    { count: missing.length },
                  )}
                </p>
                {reason.canReconnect
                  ? (
                    <Button
                      aria-busy={reason.connecting || undefined}
                      className="pointer-coarse:h-11"
                      disabled={reason.connecting}
                      onClick={reason.onReconnect}
                      type="button"
                      variant="outline"
                    >
                      {reason.connecting
                        ? (
                          <LoaderCircleIcon
                            aria-hidden="true"
                            className="animate-spin"
                          />
                        )
                        : null}
                      {translate("settings.connections.action.reconnect")}
                    </Button>
                  )
                  : null}
              </div>
            )}
        </div>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">
          {translate("integrations.slack.can.scopeNames")}
        </summary>
        <div className="mt-2 flex flex-col gap-1">
          {[...available, ...missing].map((ability) => (
            <p
              className="m-0 text-xs text-muted-foreground"
              key={ability.sentence}
            >
              {translate("integrations.slack.can.scopeLine", {
                ability: translate(ability.sentence),
                scopes: new Intl.ListFormat(locale, { type: "unit" }).format(
                  ability.scopes,
                ),
              })}
            </p>
          ))}
        </div>
      </details>
    </div>
  );
}
