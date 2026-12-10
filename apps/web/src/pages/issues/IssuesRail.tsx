import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { BatchNotice } from "./batch-notice-model.ts";

function BatchRow(
  { notice, repository }: {
    readonly notice: BatchNotice;
    readonly repository: string | null;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.Stack
      gap="none"
      data-batch-notice={notice.batchId}
      data-batch-state={notice.state}
    >
      {repository === null
        ? null
        : <UI.Text variant="caption">{repository}</UI.Text>}
      <UI.ListRow
        title={translate("issues.rail.batch.detail" as never, {
          done: notice.done,
          max: notice.max,
          tail: notice.tail,
          number: notice.number,
        })}
        detail={notice.state === "waiting"
          ? translate("issues.rail.batch.asks" as never)
          : undefined}
        badge={
          <UI.StatusDot size="small" tone={notice.tone}>
            {translate("issues.rail.batch.state" as never, {
              state: notice.state,
            })}
          </UI.StatusDot>
        }
        trailing={
          <UI.Button
            variant="secondary"
            aria-label={translate("issues.rail.batch.open" as never, {
              repository: repository ?? "",
              named: repository === null ? "no" : "yes",
            })}
            onClick={() =>
              void navigate({
                to: "/tasks/issues/batches/$batchId",
                params: { batchId: notice.batchId },
              })}
          >
            {translate("issues.batch.open" as never)}
          </UI.Button>
        }
      />
    </UI.Stack>
  );
}

export function IssuesRail(
  { admin, batches, missingHint, notices, repositories }: {
    readonly admin: boolean;
    readonly batches: boolean;
    readonly missingHint: boolean;
    readonly notices: readonly BatchNotice[];
    readonly repositories: ReadonlyMap<string, string> | null;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.Stack gap="standard" data-testid="issues-rail">
      {batches
        ? (
          <UI.Panel data-testid="issues-rail-batches">
            <UI.PanelHead
              title={translate("issues.rail.batches.title" as never)}
              action={
                <UI.Link
                  href="/tasks/issues/batches"
                  onClick={(event) => {
                    event.preventDefault();
                    void navigate({
                      to: "/tasks/issues/batches",
                      search: { repository: undefined },
                    });
                  }}
                >
                  {translate("issues.rail.batches.viewAll" as never)}
                </UI.Link>
              }
            />
            {notices.length === 0
              ? (
                <UI.Stack gap="compact">
                  <UI.Text variant="muted">
                    {translate("issues.rail.batches.none" as never)}
                  </UI.Text>
                  <UI.Link
                    href="/tasks/issues/batches/new"
                    onClick={(event) => {
                      event.preventDefault();
                      void navigate({
                        to: "/tasks/issues/batches/new",
                        search: { repository: undefined },
                      });
                    }}
                  >
                    {translate("issues.rail.batches.start" as never)}
                  </UI.Link>
                </UI.Stack>
              )
              : notices.map((notice) => (
                <BatchRow
                  key={notice.batchId}
                  notice={notice}
                  repository={repositories?.get(notice.repositoryId) ?? null}
                />
              ))}
          </UI.Panel>
        )
        : null}
      {missingHint
        ? (
          <UI.Panel data-testid="issues-missing-hint">
            <UI.PanelHead
              title={translate("issues.rail.missing.title" as never)}
            />
            <UI.Stack gap="tight">
              <UI.Text variant="muted">
                {translate("issues.hint.text" as never)}
              </UI.Text>
              {admin
                ? (
                  <UI.Link
                    href="/settings/organization/integrations"
                    onClick={(event) => {
                      event.preventDefault();
                      void navigate({
                        to: "/settings/organization/integrations",
                      });
                    }}
                  >
                    {translate("issues.hint.link" as never)}
                  </UI.Link>
                )
                : null}
            </UI.Stack>
          </UI.Panel>
        )
        : null}
    </UI.Stack>
  );
}
