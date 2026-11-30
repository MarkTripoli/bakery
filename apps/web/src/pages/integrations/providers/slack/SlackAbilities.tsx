import * as UI from "@bakery/ui";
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
      <UI.Text variant="muted">
        {translate("integrations.slack.can.unknown")}
      </UI.Text>
    );
  }
  const { available, missing } = slackAbilities(scopeNames);
  return (
    <UI.Stack gap="compact">
      <UI.Stack gap="tight">
        {available.map((ability) => (
          <UI.Text key={ability.sentence}>
            {translate(ability.sentence)}
          </UI.Text>
        ))}
      </UI.Stack>
      {missing.length === 0
        ? null
        : (
          <UI.Stack data-testid="abilities-not-available" gap="tight">
            <UI.Text variant="strong">
              {translate("integrations.slack.can.notAvailable")}
            </UI.Text>
            {missing.map((ability) => (
              <UI.Text key={ability.sentence} variant="muted">
                <UI.IconGlyph
                  label={translate("integrations.slack.can.notAvailable")}
                  name="close"
                  size="small"
                />{" "}
                {translate(ability.sentence)}
              </UI.Text>
            ))}
            {reason === null ? null : (
              <UI.Inline gap="compact">
                <UI.Text variant="muted">
                  {translate(
                    reason.canReconnect
                      ? "integrations.slack.can.notGrantedReconnect"
                      : "integrations.slack.can.notGrantedAdmin",
                    { count: missing.length },
                  )}
                </UI.Text>
                {reason.canReconnect
                  ? (
                    <UI.Button
                      disabled={reason.connecting}
                      loading={reason.connecting}
                      onClick={reason.onReconnect}
                      type="button"
                      variant="secondary"
                    >
                      {translate("settings.connections.action.reconnect")}
                    </UI.Button>
                  )
                  : null}
              </UI.Inline>
            )}
          </UI.Stack>
        )}
      <UI.Disclosure summary={translate("integrations.slack.can.scopeNames")}>
        <UI.Stack gap="tight">
          {[...available, ...missing].map((ability) => (
            <UI.Text key={ability.sentence} variant="caption">
              {translate("integrations.slack.can.scopeLine", {
                ability: translate(ability.sentence),
                scopes: new Intl.ListFormat(locale, { type: "unit" }).format(
                  ability.scopes,
                ),
              })}
            </UI.Text>
          ))}
        </UI.Stack>
      </UI.Disclosure>
    </UI.Stack>
  );
}
