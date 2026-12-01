import { useMemo } from "react";
import * as UI from "@bakery/ui";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import type { WorkflowVersionResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  allOrganizationMembersQueryOptions,
  workflowDraftRevisionsQueryOptions,
} from "../../api/query.ts";
import { isConflictFailure } from "../../app/async-state.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  historyEntries,
  type HistoryEntry,
  type StepChange,
} from "./draft-history-state.ts";
import { changedWhen } from "./skills-state.ts";
import { stepName } from "./workflow-state.ts";

const KEY = "library.workflow.editor.history";

export function DraftHistoryPanel(
  { workflowId, draft, saved, onClose, onUndone }: {
    readonly workflowId: string;
    readonly draft: WorkflowVersionResponse;
    readonly saved: boolean;
    readonly onClose: () => void;
    readonly onUndone: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const say = (name: string, values?: Record<string, string | number>) =>
    translate(`${KEY}.${name}` as never, values as never);

  const revisions = useInfiniteQuery(
    workflowDraftRevisionsQueryOptions(api, scope, workflowId),
  );
  const members = useQuery(allOrganizationMembersQueryOptions(api, scope));

  const entries = useMemo(
    () =>
      historyEntries(
        (revisions.data?.pages ?? []).flatMap((page) => page.items),
        { definition: draft.normalizedSpec, digest: draft.digest },
      ),
    [revisions.data, draft.normalizedSpec, draft.digest],
  );

  const undo = useMutation({
    mutationKey: ["workflowDraftUndos.create"],
    mutationFn: async () => {
      const result = await api.undoWorkflowDraft({
        organizationId: scope.organizationId as string,
        workflowId,
        versionId: draft.id,
        version: draft.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: onUndone,
  });

  const nameOfStep = (change: StepChange) =>
    stepName(
      {
        kind: "step",
        id: change.id,
        uses: change.uses,
        agentVersionId: null,
        ...(change.name === undefined ? {} : { name: change.name }),
      },
      translate as never,
    );
  const summaryOf = (changes: readonly StepChange[]) => {
    const [only] = changes;
    if (changes.length === 0) return say("other");
    if (changes.length > 1 || only === undefined) {
      return say("many", { count: changes.length });
    }
    return say(only.kind, { step: nameOfStep(only) });
  };
  const wordsOf = (entry: HistoryEntry) =>
    entry.undone === null
      ? summaryOf(entry.changes)
      : say("undid", { summary: summaryOf(entry.undone) });
  const whoOf = (entry: HistoryEntry) =>
    members.data?.items.find((member) =>
      member.principalId === entry.replacedBy
    )?.displayName ?? say("someone");

  const now = new Date();
  const last = entries[0];
  const conflict = undo.isError && isConflictFailure(undo.error);
  const failedLoading = revisions.isError;
  const loading = revisions.isPending;
  const state = loading
    ? "loading"
    : failedLoading
    ? "error"
    : entries.length === 0
    ? "empty"
    : "ready";

  return (
    <UI.InspectorPanel
      id="editor-draft-history"
      label={say("title")}
      variant="column"
      header={
        <UI.Inline gap="compact" variant="between">
          <UI.Text variant="strong">{say("title")}</UI.Text>
          <UI.Button onClick={onClose} variant="quiet">
            {say("close")}
          </UI.Button>
        </UI.Inline>
      }
    >
      <UI.Stack gap="standard">
        {last === undefined ? null : (
          <UI.Stack gap="compact">
            <UI.Text>{say("lastChange", { summary: wordsOf(last) })}</UI.Text>
            <UI.Button
              disabled={!saved || undo.isPending}
              loading={undo.isPending}
              onClick={() => undo.mutate()}
              variant="secondary"
            >
              {say("undo")}
            </UI.Button>
            {saved
              ? null
              : <UI.Text variant="muted">{say("undoWait")}</UI.Text>}
          </UI.Stack>
        )}
        {!undo.isError ? null : (
          <UI.InlineNotice role="alert" tone="error">
            <UI.Stack gap="compact">
              <UI.Text>
                {conflict ? say("conflict") : say("undoFailed")}
              </UI.Text>
              {!conflict ? null : (
                <UI.Inline gap="compact">
                  <UI.Button
                    onClick={() => {
                      undo.reset();
                      void revisions.refetch();
                    }}
                    variant="secondary"
                  >
                    {say("reload")}
                  </UI.Button>
                </UI.Inline>
              )}
            </UI.Stack>
          </UI.InlineNotice>
        )}
        {state === "error"
          ? (
            <UI.InlineNotice role="alert" tone="error">
              <UI.Stack gap="compact">
                <UI.Text>{say("failed")}</UI.Text>
                <UI.Inline gap="compact">
                  <UI.Button
                    onClick={() => void revisions.refetch()}
                    variant="secondary"
                  >
                    {say("retry")}
                  </UI.Button>
                </UI.Inline>
              </UI.Stack>
            </UI.InlineNotice>
          )
          : state === "loading"
          ? (
            <UI.Stack gap="compact" role="status">
              <UI.Text variant="muted">{say("loading")}</UI.Text>
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          )
          : (
            <UI.DataTable<HistoryEntry>
              caption={say("caption")}
              captionHidden
              columns={[
                {
                  id: "when",
                  header: say("colWhen"),
                  cell: (entry) => (
                    <UI.Text
                      title={new Date(entry.replacedAt).toLocaleString(
                        locale,
                        { timeZone },
                      )}
                    >
                      {changedWhen(entry.replacedAt, now, locale, timeZone)}
                    </UI.Text>
                  ),
                },
                {
                  id: "who",
                  header: say("colWho"),
                  cell: (entry) => whoOf(entry),
                },
                {
                  id: "what",
                  header: say("colWhat"),
                  cell: (entry) => wordsOf(entry),
                },
              ]}
              emptyMessage={say("empty")}
              getRowKey={(entry) => entry.id}
              getRowAttributes={(entry) => ({ "data-revision": entry.id })}
              rows={[...entries]}
              state={entries.length === 0 ? "empty" : "ready"}
            />
          )}
        {!revisions.hasNextPage ? null : (
          <UI.Button
            disabled={revisions.isFetchingNextPage}
            loading={revisions.isFetchingNextPage}
            onClick={() => void revisions.fetchNextPage()}
            variant="secondary"
          >
            {say("older")}
          </UI.Button>
        )}
      </UI.Stack>
    </UI.InspectorPanel>
  );
}
