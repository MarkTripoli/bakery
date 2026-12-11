import * as UI from "@bakery/ui";
import type { AccessTokenRecord } from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { dayFirstDateLocale } from "../people/people-shared.ts";
import { tokenScopesLabel } from "./token-scopes.ts";

type TokenListProps = {
  readonly caption: string;
  readonly rows: readonly AccessTokenRecord[];
  readonly phone: boolean;
  readonly busy: boolean;
  readonly ownerOf?: (token: AccessTokenRecord) => string;
  readonly rowTestId: (token: AccessTokenRecord) => string;
  readonly revokeTestId: (token: AccessTokenRecord) => string;
  readonly onRevoke: (token: AccessTokenRecord) => void;
};

export function TokenList(props: TokenListProps) {
  const { translate, locale, timeZone } = useI18n();
  const { caption, rows, phone, ownerOf } = props;
  const when = new Intl.DateTimeFormat(dayFirstDateLocale(locale), {
    dateStyle: "medium",
    timeZone,
  });
  const date = (value: string) => when.format(new Date(value));
  const ending = (token: AccessTokenRecord) =>
    translate("settings.orgAccess.token.ending", {
      ending: token.prefix.slice(-4),
    });
  const lastUsed = (token: AccessTokenRecord) =>
    token.lastUsedAt === null
      ? translate("settings.orgAccess.token.neverUsed")
      : date(token.lastUsedAt);
  const expired = (token: AccessTokenRecord) =>
    Date.parse(token.expiresAt) <= Date.now()
      ? (
        <UI.StatusBadge status="degraded">
          {translate("settings.orgAccess.token.expired")}
        </UI.StatusBadge>
      )
      : null;
  const revoke = (token: AccessTokenRecord) => (
    <UI.Button
      aria-label={translate("settings.orgAccess.token.revokeNamed", {
        name: token.name,
      })}
      data-testid={props.revokeTestId(token)}
      disabled={props.busy}
      onClick={() => props.onRevoke(token)}
      type="button"
      variant="destructive-quiet"
    >
      {translate("settings.orgAccess.token.revoke")}
    </UI.Button>
  );

  if (phone) {
    return (
      <UI.Stack aria-label={caption} gap="none" role="list">
        {rows.map((token) => (
          <div
            data-testid={props.rowTestId(token)}
            key={token.id}
            role="listitem"
          >
            <UI.StackedRow flush title={token.name} titleLines="wrap">
              {ownerOf
                ? <UI.Text variant="caption">{ownerOf(token)}</UI.Text>
                : null}
              <UI.Text variant="caption">
                {`${ending(token)} · ${
                  tokenScopesLabel(translate, token.scopes)
                }`}
              </UI.Text>
              <UI.Inline gap="compact">
                <UI.Text variant="caption">
                  {`${
                    translate("settings.orgAccess.token.expiresOn", {
                      date: date(token.expiresAt),
                    })
                  } · ${
                    token.lastUsedAt === null
                      ? translate("settings.orgAccess.token.neverUsedLine")
                      : translate("settings.orgAccess.token.lastUsedOn", {
                        date: date(token.lastUsedAt),
                      })
                  }`}
                </UI.Text>
                {expired(token)}
              </UI.Inline>
              <UI.Inline gap="compact">{revoke(token)}</UI.Inline>
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }

  return (
    <UI.DataTable<AccessTokenRecord>
      caption={caption}
      captionHidden
      columns={[
        {
          id: "token",
          header: translate("settings.orgAccess.column.token"),
          width: "30%",
          cell: (token) => (
            <UI.Stack gap="none">
              <span>{token.name}</span>
              <UI.Text variant="caption">{ending(token)}</UI.Text>
            </UI.Stack>
          ),
        },
        ...(ownerOf
          ? [{
            id: "owner",
            header: translate("settings.orgAccess.column.owner"),
            cell: ownerOf,
          }]
          : []),
        {
          id: "scope",
          header: translate("settings.orgAccess.token.scope"),
          cell: (token) => tokenScopesLabel(translate, token.scopes),
        },
        {
          id: "expires",
          header: translate("settings.orgAccess.column.expires"),
          cell: (token) => (
            <UI.Inline gap="compact">
              <span>{date(token.expiresAt)}</span>
              {expired(token)}
            </UI.Inline>
          ),
        },
        {
          id: "lastUsed",
          header: translate("settings.orgAccess.column.lastUsed"),
          cell: lastUsed,
        },
        {
          id: "actions",
          header: translate("settings.orgAccess.column.actions"),
          align: "end",
          cell: revoke,
        },
      ]}
      getRowAttributes={(token) => ({
        "data-testid": props.rowTestId(token),
      })}
      getRowKey={(token) => token.id}
      rowSize="double"
      rows={[...rows]}
      state="ready"
      variant="ruled"
    />
  );
}
