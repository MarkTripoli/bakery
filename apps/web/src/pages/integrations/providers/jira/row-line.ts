import type { MessageKey } from "@bakery/i18n";
import { jiraDetailsOf, jiraStateOf } from "./model.ts";

export { jiraStateOf };
import type { IntegrationConnection } from "../../../../api/client.ts";

type Translate = (
  key: MessageKey,
  values?: Readonly<Record<string, string | number>>,
) => string;

export function jiraRowLine(
  connection: IntegrationConnection,
  translate: Translate,
  formatTime: (iso: string) => string,
): string | undefined {
  const state = jiraStateOf(connection);
  if (state === "needsToken") {
    return translate("integrations.jira.row.needsToken");
  }
  if (state === "removed") return translate("settings.connections.row.removed");
  const name = jiraDetailsOf(connection).connectedAs;
  if (name === null) return undefined;
  return connection.lastCheckedAt === null
    ? translate("integrations.jira.row.connectedAs", { name })
    : translate("integrations.jira.row.connectedAsChecked", {
      name,
      time: formatTime(connection.lastCheckedAt),
    });
}
