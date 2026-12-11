import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { AccountMenu } from "../AccountMenu.tsx";
import {
  accessOf,
  enforcementOf,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./presentation.ts";

type RulesPanelProps = {
  readonly rows: readonly RuleEntry[];
  readonly published: ReadonlyMap<string, RuleEntry>;
  readonly changed: ReadonlySet<string>;
  readonly phone: boolean;
  readonly onEdit: (ruleKey: string) => void;
};

export function RulesPanel(
  { rows, published, changed, phone, onEdit }: RulesPanelProps,
) {
  const { translate } = useI18n();
  const nameOf = (row: RuleEntry) => translate(RULE_NAME[row.ruleKey]);
  const wasText = (
    row: RuleEntry,
    read: (entry: RuleEntry) => MessageKey,
  ) => {
    const before = published.get(row.ruleKey);
    if (!before || !changed.has(row.ruleKey)) return null;
    if (read(before) === read(row)) return null;
    return translate("settings.repositoryRules.was", {
      value: translate(read(before)),
    });
  };
  const was = (row: RuleEntry, read: (entry: RuleEntry) => MessageKey) => {
    const text = wasText(row, read);
    return text === null ? null : <UI.Text variant="muted">{text}</UI.Text>;
  };
  const editedBadge = (row: RuleEntry) =>
    changed.has(row.ruleKey)
      ? <UI.Badge>{translate("settings.repositoryRules.edited")}</UI.Badge>
      : null;
  const moreMenu = (row: RuleEntry) => {
    const name = nameOf(row);
    return (
      <AccountMenu
        align="end"
        items={[{
          id: "edit",
          label: translate("settings.repositoryRules.edit"),
          disabled: false,
        }]}
        label={translate("settings.repositoryRules.more.named", { rule: name })}
        onSelect={() => onEdit(row.ruleKey)}
        trigger={
          <>
            {translate("settings.repositoryRules.more")}
            <UI.VisuallyHidden>
              {translate("settings.repositoryRules.more.about", {
                rule: name,
              })}
            </UI.VisuallyHidden>
          </>
        }
      />
    );
  };

  if (phone) {
    return (
      <UI.Stack
        aria-label={translate("settings.repositoryRules.table.caption")}
        gap="none"
        role="list"
      >
        {rows.map((row) => (
          <div key={row.ruleKey} role="listitem">
            <UI.StackedRow
              title={
                <UI.Inline gap="compact">
                  <span>{nameOf(row)}</span>
                  {editedBadge(row)}
                </UI.Inline>
              }
            >
              <UI.Text variant="caption">
                {[
                  translate("settings.repositoryRules.enforcementAccess", {
                    enforcement: translate(enforcementOf(row)),
                    access: translate(
                      row.locked
                        ? "settings.repositoryRules.access.lockedShort"
                        : "settings.repositoryRules.access.overrideShort",
                    ),
                  }),
                  wasText(row, enforcementOf),
                  wasText(row, accessOf),
                ].filter((part) => part !== null).join(" · ")}
              </UI.Text>
              <UI.Text variant="caption">
                {summarize(row, translate)}
              </UI.Text>
              <UI.Inline gap="compact">{moreMenu(row)}</UI.Inline>
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }

  return (
    <UI.DataTable<RuleEntry>
      caption={translate("settings.repositoryRules.table.caption")}
      captionHidden
      columns={[
        {
          id: "rule",
          header: translate("settings.repositoryRules.column.rule"),
          cell: (row) => (
            <UI.Stack gap="tight">
              <UI.Inline>
                <UI.Text>{nameOf(row)}</UI.Text>
                {editedBadge(row)}
              </UI.Inline>
              <UI.ExpandableText
                hideControlLabel={translate(
                  "repository.rules.summary.hide.named",
                  { rule: nameOf(row) },
                )}
                hideLabel={translate("core.actions.showLess")}
                showControlLabel={translate(
                  "repository.rules.summary.show.named",
                  { rule: nameOf(row) },
                )}
                showLabel={translate("core.actions.showAll")}
              >
                {summarize(row, translate)}
              </UI.ExpandableText>
            </UI.Stack>
          ),
        },
        {
          id: "enforcement",
          width: "18%",
          header: (
            <UI.Inline gap="compact">
              {translate("settings.repositoryRules.column.enforcement")}
              <UI.HelpTip
                closeLabel={translate("repository.rules.help.close")}
                label={translate("repository.rules.help.enforcement")}
              >
                {translate("repository.rules.column.enforcement.help")}
              </UI.HelpTip>
            </UI.Inline>
          ),
          cell: (row) => (
            <UI.Stack gap="tight">
              <UI.Text>{translate(enforcementOf(row))}</UI.Text>
              {was(row, enforcementOf)}
            </UI.Stack>
          ),
        },
        {
          id: "access",
          width: "24%",
          header: (
            <UI.Inline gap="compact">
              {translate("settings.repositoryRules.column.access")}
              <UI.HelpTip
                closeLabel={translate("repository.rules.help.close")}
                label={translate("settings.repositoryRules.help.accessLabel")}
              >
                {translate("settings.repositoryRules.help.access")}
              </UI.HelpTip>
            </UI.Inline>
          ),
          cell: (row) => (
            <UI.Stack gap="tight">
              <UI.Text>{translate(accessOf(row))}</UI.Text>
              {was(row, accessOf)}
            </UI.Stack>
          ),
        },
        {
          id: "actions",
          header: translate("settings.repositoryRules.column.actions"),
          align: "end",
          width: "12%",
          cell: moreMenu,
        },
      ]}
      getRowKey={(row) => row.ruleKey}
      rowSize="auto"
      rows={[...rows]}
      state="ready"
      variant="ruled"
    />
  );
}
