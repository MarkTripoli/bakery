import { useMemo } from "react";
import { DataTable } from "@/components/ui/data-table";
import { Loader2Icon } from "lucide-react";
import { SkillNotice } from "@/components/skills/skill-layout";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Skeleton } from "@/components/ui/skeleton";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { WorkflowVersionResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  allOrganizationMembersQueryOptions,
  workflowDraftRevisionsQueryOptions,
} from "../../api/query.ts";
import { isConflictFailure } from "../../app/async-state.ts";
import type { MessageKey } from "@bakery/i18n";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, waitsForConnection } from "../../shell/offline-read.tsx";
import {
  historyEntries,
  type HistoryEntry,
  type StepChange,
} from "./draft-history-state.ts";
import { EditorPanel } from "./EditorPanel.tsx";
import { changedWhen } from "./skills-state.ts";
import { stepName } from "./workflow-state.ts";

const KEY = "library.workflow.editor.history" as const;

type HistoryName = Extract<MessageKey, `${typeof KEY}.${string}`> extends
  `${typeof KEY}.${infer Name}` ? Name : never;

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
  const navigate = useNavigate();
  const say = (name: HistoryName, values?: Record<string, string | number>) =>
    translate(`${KEY}.${name}` as const, values);

  const revisions = useInfiniteQuery(
    workflowDraftRevisionsQueryOptions(api, scope, workflowId),
  );
  const members = useQuery(allOrganizationMembersQueryOptions(api, scope));

  const entries = useMemo(
    () =>
      historyEntries(
        (revisions.data?.pages ?? []).flatMap((page) => page.items),
        {
          definition: draft.normalizedSpec,
          digest: draft.digest,
          originKind: draft.originKind,
          originConversationId: draft.originConversationId,
        },
      ),
    [
      revisions.data,
      draft.normalizedSpec,
      draft.digest,
      draft.originKind,
      draft.originConversationId,
    ],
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
    change.name === undefined && change.label !== undefined
      ? translate(change.label)
      : stepName(
        {
          kind: "step",
          id: change.id,
          uses: change.uses,
          agentVersionId: null,
          ...(change.name === undefined ? {} : { name: change.name }),
        },
        translate,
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
  const undoneWordsOf = (changes: readonly StepChange[]) => {
    const [only] = changes;
    if (changes.length === 0) return say("undoneOther");
    if (changes.length > 1 || only === undefined) {
      return say("undoneMany", { count: changes.length });
    }
    return say(`undone_${only.kind}` as const, { step: nameOfStep(only) });
  };
  const lastChangeOf = (entry: HistoryEntry) =>
    entry.undone === null
      ? say("lastChange", { summary: summaryOf(entry.changes) })
      : say("lastUndid", { summary: undoneWordsOf(entry.undone) });
  const nameOfPerson = (entry: HistoryEntry) =>
    members.data?.items.find((member) =>
      member.principalId === entry.replacedBy
    )?.displayName ?? say("someone");
  const whoOf = (entry: HistoryEntry) => {
    const name = nameOfPerson(entry);
    if (entry.origin.kind === "person") return name;
    const words = say("byBakery", { name });
    const conversationId = entry.origin.conversationId;
    return conversationId === null ? words : (
      <InlineLink
        href={`/shared/conversations/${conversationId}`}
        onClick={(event) => {
          event.preventDefault();
          void navigate({
            to: "/shared/conversations/$conversationId",
            params: { conversationId },
          });
        }}
      >
        {words}
      </InlineLink>
    );
  };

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

  const closeButton = (
    <Button onClick={onClose} variant="outline">
      {say("close")}
    </Button>
  );

  const content = (
    <div className="flex flex-col gap-4">
      {last === undefined
        ? null
        : (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm">{lastChangeOf(last)}</p>
            <Button
              aria-busy={undo.isPending || undefined}
              disabled={!saved || undo.isPending}
              onClick={() => undo.mutate()}
            >
              {undo.isPending
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {say("undo")}
            </Button>
            {saved
              ? null
              : <p className="text-sm text-foreground/70">{say("undoWait")}</p>}
          </div>
        )}
      {!undo.isError ? null : (
        <SkillNotice role="alert" tone="error">
          <div className="flex flex-col gap-2">
            <p>
              {conflict ? say("conflict") : say("undoFailed")}
            </p>
            {!conflict
              ? null
              : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => {
                      undo.reset();
                      void revisions.refetch();
                    }}
                    variant="outline"
                  >
                    {say("reload")}
                  </Button>
                </div>
              )}
          </div>
        </SkillNotice>
      )}
      {state === "error"
        ? (
          <SkillNotice role="alert" tone="error">
            <div className="flex flex-col gap-2">
              <p>{say("failed")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void revisions.refetch()}
                  variant="outline"
                >
                  {say("retry")}
                </Button>
              </div>
            </div>
          </SkillNotice>
        )
        : waitsForConnection(revisions)
        ? <OfflineRead message={translate("shell.states.historyOffline")} />
        : state === "loading"
        ? (
          <div className="flex flex-col gap-2" role="status">
            <p className="text-sm text-foreground/70">{say("loading")}</p>
            <Skeleton className="h-5 w-full motion-reduce:animate-none" />
            <Skeleton className="h-5 w-full motion-reduce:animate-none" />
            <Skeleton className="h-5 w-full motion-reduce:animate-none" />
          </div>
        )
        : (
          <DataTable<HistoryEntry>
            caption={say("caption")}
            captionHidden
            columns={[
              {
                id: "when",
                header: say("colWhen"),
                width: "30%",
                cell: (entry) => (
                  <span
                    className="text-sm"
                    title={new Date(entry.replacedAt).toLocaleString(
                      locale,
                      { timeZone },
                    )}
                  >
                    {changedWhen(entry.replacedAt, now, locale, timeZone)}
                  </span>
                ),
              },
              {
                id: "who",
                header: say("colWho"),
                width: "40%",
                cell: (entry) => whoOf(entry),
              },
              {
                id: "what",
                header: say("colWhat"),
                width: "30%",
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
        <Button
          aria-busy={revisions.isFetchingNextPage || undefined}
          className="self-start"
          disabled={revisions.isFetchingNextPage}
          onClick={() => void revisions.fetchNextPage()}
          variant="outline"
        >
          {revisions.isFetchingNextPage
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {say("older")}
        </Button>
      )}
    </div>
  );

  return (
    <EditorPanel
      hideable={false}
      id="editor-draft-history"
      label={say("title")}
      title={say("title")}
      footer={closeButton}
    >
      {content}
    </EditorPanel>
  );
}
