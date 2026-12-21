import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Panel, PanelHead } from "@/components/ui/panel";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { BatchNotice } from "./batch-notice-model.ts";
import { StatusDot } from "./status-dot.tsx";

function BatchRow(
  { notice, repository }: {
    readonly notice: BatchNotice;
    readonly repository: string | null;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <div
      className="flex min-w-0 flex-col border-t border-line pt-4"
      data-batch-notice={notice.batchId}
      data-batch-state={notice.state}
    >
      {repository === null
        ? null
        : <p className="text-xs text-subtle">{repository}</p>}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium break-words">
            {translate("issues.rail.batch.detail", {
              done: notice.done,
              max: notice.max,
              tail: notice.tail,
              number: notice.number,
            })}
          </p>
          {notice.state === "waiting"
            ? (
              <p className="text-sm text-subtle">
                {translate("issues.rail.batch.asks")}
              </p>
            )
            : null}
          <StatusDot tone={notice.tone}>
            {translate("issues.rail.batch.state", {
              state: notice.state,
            })}
          </StatusDot>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          aria-label={translate("issues.rail.batch.open", {
            repository: repository ?? "",
            named: repository === null ? "no" : "yes",
          })}
          onClick={() =>
            void navigate({
              to: "/tasks/issues/batches/$batchId",
              params: { batchId: notice.batchId },
            })}
        >
          {translate("issues.batch.open")}
        </Button>
      </div>
    </div>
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
    <div
      className="flex w-full min-w-0 flex-col gap-4 lg:w-80 lg:shrink-0"
      data-testid="issues-rail"
    >
      {batches
        ? (
          <div data-testid="issues-rail-batches">
            <Panel>
              <PanelHead
                title={translate("issues.rail.batches.title")}
                action={
                  <InlineLink
                    className="text-sm"
                    href="/tasks/issues/batches"
                    onClick={(event) => {
                      event.preventDefault();
                      void navigate({
                        to: "/tasks/issues/batches",
                        search: { repository: undefined },
                      });
                    }}
                  >
                    {translate("issues.rail.batches.viewAll")}
                  </InlineLink>
                }
              />
              <div className="flex min-w-0 flex-col gap-4 px-5 pb-5">
                <p className="text-sm text-subtle">
                  {translate("issues.rail.batches.lead")}
                </p>
                {notices.length === 0
                  ? (
                    <div className="flex min-w-0 flex-col gap-2">
                      <p className="text-sm text-subtle">
                        {translate("issues.rail.batches.none")}
                      </p>
                      <InlineLink
                        className="w-fit text-sm"
                        href="/tasks/issues/batches/new"
                        onClick={(event) => {
                          event.preventDefault();
                          void navigate({
                            to: "/tasks/issues/batches/new",
                            search: {
                              repository: undefined,
                              issues: undefined,
                            },
                          });
                        }}
                      >
                        {translate("issues.rail.batches.start")}
                      </InlineLink>
                    </div>
                  )
                  : notices.map((notice) => (
                    <BatchRow
                      key={notice.batchId}
                      notice={notice}
                      repository={repositories?.get(notice.repositoryId) ??
                        null}
                    />
                  ))}
              </div>
            </Panel>
          </div>
        )
        : null}
      {missingHint
        ? (
          <div data-testid="issues-missing-hint">
            <Panel>
              <PanelHead title={translate("issues.rail.missing.title")} />
              <div className="flex min-w-0 flex-col gap-2 px-5 pb-5">
                <p className="text-sm text-subtle">
                  {translate("issues.hint.text")}
                </p>
                {admin
                  ? (
                    <InlineLink
                      className="w-fit text-sm"
                      href="/settings/organization/integrations"
                      onClick={(event) => {
                        event.preventDefault();
                        void navigate({
                          to: "/settings/organization/integrations",
                        });
                      }}
                    >
                      {translate("issues.hint.link")}
                    </InlineLink>
                  )
                  : null}
              </div>
            </Panel>
          </div>
        )
        : null}
    </div>
  );
}
