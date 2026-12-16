import { useQuery } from "@tanstack/react-query";
import { InlineLink } from "@/components/ui/inline-link";
import { IN_NEW_TAB, OpensInNewTab } from "./task-tools/elsewhere.tsx";
import { useBakeryApi } from "../api/context.tsx";
import type { TicketTaskLinkResponse } from "../api/client.ts";
import {
  externalTicketQueryOptions,
  ticketLinksByTaskQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { issueNumber, issueSnapshot } from "./issue-state.ts";

function IssueLine(
  { link, label }: {
    readonly link: TicketTaskLinkResponse;
    readonly label: "fromIssue" | "mentions";
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const issue = useQuery({
    ...externalTicketQueryOptions(api, scope, link.externalTicketId),
    enabled: scope.organizationId !== null,
  });
  const row = issue.data;
  if (row === undefined) return null;
  const snapshot = issueSnapshot(row);
  const number = issueNumber(row);
  const reference = number === null
    ? snapshot.repository
    : `${snapshot.repository}#${number}`;
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
      data-ui-region="issue-line"
    >
      <span className="text-muted-foreground">
        {translate(`tasks.fromIssue.${label}` as never)}
      </span>
      <InlineLink
        className="font-normal text-foreground no-underline hover:underline"
        href={`/tasks/issues/${row.id}`}
        {...IN_NEW_TAB}
      >
        {reference} {snapshot.title}
        <OpensInNewTab />
      </InlineLink>
      <InlineLink
        className="font-normal text-muted-foreground no-underline hover:underline"
        href={row.safeUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={translate("tasks.fromIssue.viewNamed" as never, {
          reference,
        })}
      >
        {translate("tasks.fromIssue.view" as never)}
        <span aria-hidden="true">↗</span>
      </InlineLink>
    </div>
  );
}

export function TaskFromIssue({ taskId }: { readonly taskId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const links = useQuery({
    ...ticketLinksByTaskQueryOptions(api, scope, taskId),
    enabled: scope.organizationId !== null,
  });
  const items = links.data?.items ?? [];
  if (items.length === 0) return null;
  const primary = items.filter((link) => link.role === "primary");
  const mentions = items.filter((link) => link.role !== "primary");
  return (
    <div className="flex flex-col gap-1.5" data-testid="task-from-issue">
      {primary.map((link) => (
        <IssueLine key={link.id} link={link} label="fromIssue" />
      ))}
      {mentions.map((link) => (
        <IssueLine key={link.id} link={link} label="mentions" />
      ))}
    </div>
  );
}
