import { RowItem, RowList } from "@/components/row-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
        <Badge className="border-warning/40 text-warning" variant="outline">
          {translate("settings.orgAccess.token.expired")}
        </Badge>
      )
      : null;
  const revoke = (token: AccessTokenRecord) => (
    <Button
      aria-label={translate("settings.orgAccess.token.revokeNamed", {
        name: token.name,
      })}
      className="text-destructive pointer-coarse:h-11"
      data-testid={props.revokeTestId(token)}
      disabled={props.busy}
      onClick={() => props.onRevoke(token)}
      size="sm"
      type="button"
      variant="ghost"
    >
      {translate("settings.orgAccess.token.revoke")}
    </Button>
  );

  if (phone) {
    return (
      <RowList label={caption}>
        {rows.map((token) => (
          <RowItem
            data-testid={props.rowTestId(token)}
            key={token.id}
            title={token.name}
          >
            {ownerOf
              ? (
                <p className="text-xs text-muted-foreground">
                  {ownerOf(token)}
                </p>
              )
              : null}
            <p className="text-xs text-muted-foreground">
              {`${ending(token)} · ${
                tokenScopesLabel(translate, token.scopes)
              }`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-muted-foreground">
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
              </p>
              {expired(token)}
            </div>
            <div className="flex flex-wrap gap-2">{revoke(token)}</div>
          </RowItem>
        ))}
      </RowList>
    );
  }

  return (
    <Table>
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[30%]">
            {translate("settings.orgAccess.column.token")}
          </TableHead>
          {ownerOf
            ? (
              <TableHead>
                {translate("settings.orgAccess.column.owner")}
              </TableHead>
            )
            : null}
          <TableHead>{translate("settings.orgAccess.token.scope")}</TableHead>
          <TableHead>
            {translate("settings.orgAccess.column.expires")}
          </TableHead>
          <TableHead>
            {translate("settings.orgAccess.column.lastUsed")}
          </TableHead>
          <TableHead className="text-right">
            {translate("settings.orgAccess.column.actions")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((token) => (
          <TableRow data-testid={props.rowTestId(token)} key={token.id}>
            <TableCell className="whitespace-normal">
              <div className="flex min-w-0 flex-col">
                <span className="break-words">{token.name}</span>
                <span className="text-xs text-muted-foreground">
                  {ending(token)}
                </span>
              </div>
            </TableCell>
            {ownerOf
              ? (
                <TableCell className="whitespace-normal">
                  {ownerOf(token)}
                </TableCell>
              )
              : null}
            <TableCell className="whitespace-normal">
              {tokenScopesLabel(translate, token.scopes)}
            </TableCell>
            <TableCell>
              <span className="flex flex-wrap items-center gap-2">
                <span>{date(token.expiresAt)}</span>
                {expired(token)}
              </span>
            </TableCell>
            <TableCell>{lastUsed(token)}</TableCell>
            <TableCell className="text-right">{revoke(token)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
