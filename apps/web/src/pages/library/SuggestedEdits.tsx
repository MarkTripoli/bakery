import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import { useBakeryApi } from "../../api/context.tsx";
import type { WorkflowEditProposalResponse } from "../../api/client.ts";
import {
  workflowEditProposalQueryOptions,
  workflowEditProposalsQueryOptions,
} from "../../api/query.ts";
import { failureStatus, isNetworkFailure } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { EditorPanel, panelTitleElement } from "./EditorPanel.tsx";
import { timeAgo } from "../batches/batch-display.ts";
import {
  type ChangeKind,
  changeLines,
  isStale,
  pendingSuggestions,
  type Preview,
  previewOf,
  refusalOf,
} from "./suggested-edit.ts";

export type SuggestionView = "suggested" | "current";

type Outcome = "applied" | "rejected" | "undone" | "undoFailed";

type Why =
  | "decided"
  | "forbidden"
  | "stale"
  | "unsaved"
  | "changed"
  | "offline"
  | "failed";

class Refused extends Error {
  constructor(readonly why: Why | null) {
    super("SUGGESTION_REFUSED");
  }
}

export type SuggestedEdits = {
  readonly pending: readonly WorkflowEditProposalResponse[];
  readonly open: boolean;
  readonly listFailed: boolean;
  readonly retryList: () => void;
  readonly shown: WorkflowEditProposalResponse | null;
  readonly opening: boolean;
  readonly openFailed: boolean;
  readonly retryOpen: () => void;
  readonly position: number;
  readonly step: (by: number) => void;
  readonly review: () => void;
  readonly close: () => void;
  readonly view: SuggestionView;
  readonly setView: (view: SuggestionView) => void;
  readonly preview: Preview | null;
  readonly stale: boolean;
  readonly unsaved: boolean;
  readonly outcome: Outcome | null;
  readonly dismissOutcome: () => void;
  readonly decide: (decision: "approve" | "reject") => void;
  readonly deciding: "approve" | "reject" | null;
  readonly refusal: Why | null;
  readonly reviewAgain: () => void;
  readonly undo: () => void;
  readonly undoing: boolean;
};

export function useSuggestedEdits(options: {
  readonly workflowId: string;
  readonly draft: {
    readonly id: string;
    readonly version: number;
    readonly status: string;
    readonly normalizedSpec: unknown;
  } | null;
  readonly away: boolean;
  readonly unsaved: boolean;
  readonly reloadDraft: () => Promise<void>;
}): SuggestedEdits {
  const { away, draft, reloadDraft, unsaved, workflowId } = options;
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const organizationId = scope.organizationId as string;
  const watching = draft !== null && draft.status === "draft" &&
    scope.organizationId !== null;
  const list = useQuery({
    ...workflowEditProposalsQueryOptions(api, scope, workflowId),
    enabled: watching,
  });
  const pending = useMemo(
    () => pendingSuggestions(list.data ?? []),
    [list.data],
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [view, setView] = useState<SuggestionView>("suggested");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [refusal, setRefusal] = useState<Why | null>(null);
  const refreshProposals = () =>
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" &&
        (queryKey[3] === "library.workflowEditProposals" ||
          queryKey[3] === "library.workflowEditProposal"),
    });
  const detail = useQuery({
    ...workflowEditProposalQueryOptions(api, scope, openId ?? ""),
    enabled: openId !== null && scope.organizationId !== null,
  });
  const shown = openId === null ? null : detail.data ?? null;
  const stale = shown !== null && isStale(shown, draft);
  const preview = useMemo(
    () =>
      shown === null || draft === null
        ? null
        : previewOf(draft.normalizedSpec, shown),
    [shown, draft],
  );

  useEffect(() => {
    if (openId !== null && !watching) setOpenId(null);
  }, [openId, watching]);

  const open = useCallback((id: string) => {
    setOpenId(id);
    setView("suggested");
    setRefusal(null);
    setOutcome(null);
    focusAfterPaint(() => panelTitleElement("editor-step-panel"));
  }, []);

  const decideNow = useMutation({
    mutationKey: ["workflowEditProposalDecisions.create"],
    networkMode: "always",
    mutationFn: async (decision: "approve" | "reject") => {
      if (shown === null) throw new Refused(null);
      if (away) throw new Refused("offline");
      if (decision === "approve" && stale) throw new Refused("stale");
      if (decision === "approve" && unsaved) throw new Refused("unsaved");
      const result = await api.decideWorkflowEditProposal({
        organizationId,
        proposalId: shown.id,
        decision,
        version: shown.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (result.ok) return decision;
      if (isNetworkFailure(result.error)) throw new Refused("offline");
      const why = refusalOf(result.error);
      if (why !== "versionMoved") throw new Refused(why);
      const fresh = await api.getWorkflowEditProposal({
        organizationId,
        proposalId: shown.id,
      });
      throw new Refused(
        fresh.ok && fresh.data.version !== shown.version ? "changed" : "stale",
      );
    },
    onSuccess: async (decision) => {
      setRefusal(null);
      setOpenId(null);
      if (decision === "approve") await reloadDraft();
      else await refreshProposals();
      setOutcome(decision === "approve" ? "applied" : "rejected");
    },
    onError: (error) => {
      const why = error instanceof Refused ? error.why : "failed";
      setRefusal(why);
      if (why === "decided") void refreshProposals();
    },
  });

  const undoNow = useMutation({
    mutationKey: ["workflowDraftUndos.create"],
    networkMode: "always",
    mutationFn: async () => {
      if (draft === null) throw new Refused(null);
      const result = await api.undoWorkflowDraft({
        organizationId,
        workflowId,
        versionId: draft.id,
        version: draft.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
    },
    onSuccess: async () => {
      await reloadDraft();
      setOutcome("undone");
    },
    onError: () => setOutcome("undoFailed"),
  });

  const position = pending.findIndex((item) => item.id === openId);
  return {
    pending,
    open: openId !== null,
    listFailed: watching && list.isError && failureStatus(list.error) !== 403,
    retryList: () => void list.refetch(),
    shown,
    opening: openId !== null && detail.isPending,
    openFailed: openId !== null && detail.isError,
    retryOpen: () => void detail.refetch(),
    position,
    step: (by) => {
      const next = pending[position + by];
      if (next !== undefined) open(next.id);
    },
    review: () => {
      const first = pending[0];
      if (first !== undefined) open(first.id);
    },
    close: () => {
      setOpenId(null);
      setRefusal(null);
      focusAfterPaint(() => document.querySelector("[data-suggested-review]"));
    },
    view: stale ? "suggested" : view,
    setView,
    preview,
    stale,
    unsaved,
    outcome,
    dismissOutcome: () => setOutcome(null),
    decide: (decision) => {
      setRefusal(null);
      decideNow.mutate(decision);
    },
    deciding: decideNow.isPending ? decideNow.variables ?? null : null,
    refusal,
    reviewAgain: () => {
      setRefusal(null);
      void detail.refetch();
    },
    undo: () => undoNow.mutate(),
    undoing: undoNow.isPending,
  };
}

export function SuggestedEditNotice(
  { edits }: { readonly edits: SuggestedEdits },
) {
  const { translate } = useI18n();
  if (edits.listFailed) {
    return (
      <ArtifactNotice
        tone="warning"
        action={
          <Button variant="outline" onClick={edits.retryList}>
            {translate("library.suggested.retry")}
          </Button>
        }
      >
        {translate("library.suggested.listFailed")}
      </ArtifactNotice>
    );
  }
  if (edits.outcome !== null) {
    const undoable = edits.outcome === "applied" ||
      edits.outcome === "undoFailed";
    return (
      <ArtifactNotice
        tone={edits.outcome === "undoFailed" ? "warning" : "information"}
        action={undoable
          ? (
            <Button
              variant="outline"
              disabled={edits.undoing}
              aria-busy={edits.undoing || undefined}
              onClick={edits.undo}
            >
              {edits.undoing
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {translate("library.suggested.undo")}
            </Button>
          )
          : undefined}
      >
        {translate(`library.suggested.outcome.${edits.outcome}` as never)}
      </ArtifactNotice>
    );
  }
  if (edits.pending.length === 0) return null;
  return (
    <ArtifactNotice
      tone="information"
      action={
        <Button
          data-suggested-review=""
          variant="outline"
          onClick={edits.review}
        >
          {translate("library.suggested.review")}
        </Button>
      }
    >
      {edits.pending.length === 1
        ? translate("library.suggested.notice.one")
        : translate("library.suggested.notice.many", {
          count: edits.pending.length,
        })}
    </ArtifactNotice>
  );
}

const NAMED: ReadonlySet<ChangeKind> = new Set(["adds", "removes", "changes"]);

export function SuggestedEditPanel(
  { canManage, edits, nameOf, onClose }: {
    readonly canManage: boolean;
    readonly edits: SuggestedEdits;
    readonly nameOf: (id: string) => string;
    readonly onClose: () => void;
  },
) {
  const { locale, translate } = useI18n();
  const navigate = useNavigate();
  const { shown } = edits;
  const blockedNotice = useRef<HTMLDivElement>(null);
  const body = (): ReactNode => {
    if (edits.openFailed) {
      return (
        <ArtifactNotice
          tone="error"
          action={
            <Button variant="outline" onClick={edits.retryOpen}>
              {translate("library.suggested.retry")}
            </Button>
          }
        >
          {translate("library.suggested.openFailed")}
        </ArtifactNotice>
      );
    }
    if (shown === null) {
      return (
        <LoadingArea>
          <p
            aria-busy="true"
            role="status"
            className="text-sm text-foreground/70"
          >
            {translate("library.suggested.loading")}
          </p>
        </LoadingArea>
      );
    }
    const errors = shown.changeSummary.diagnostics.errors;
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-foreground/70">
          {translate("library.suggested.source", {
            time: timeAgo(shown.createdAt, Date.now(), locale),
          })}
          {shown.conversationId === null ? null : (
            <>
              {" "}
              <InlineLink
                href={`/shared/conversations/${shown.conversationId}`}
                onClick={(event) => {
                  event.preventDefault();
                  void navigate({
                    to: "/shared/conversations/$conversationId",
                    params: { conversationId: shown.conversationId as string },
                  });
                }}
              >
                {translate("library.suggested.openConversation")}
              </InlineLink>
            </>
          )}
        </p>
        {edits.stale ? null : (
          <ToggleGroup
            aria-label={translate("library.suggested.switch.label")}
            className="self-start"
            data-name="suggested-edit-view"
            onValueChange={(value) => {
              if (value === "") return;
              edits.setView(value as SuggestionView);
            }}
            type="single"
            value={edits.view}
            variant="outline"
          >
            <ToggleGroupItem className="pointer-coarse:h-11" value="suggested">
              {translate("library.suggested.switch.suggested")}
            </ToggleGroupItem>
            <ToggleGroupItem className="pointer-coarse:h-11" value="current">
              {translate("library.suggested.switch.current")}
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        {edits.view === "suggested"
          ? (
            <p className="text-sm text-foreground/70">
              {translate("library.suggested.previewing")}
            </p>
          )
          : null}
        {edits.stale || edits.unsaved
          ? (
            <Alert
              ref={blockedNotice}
              data-variant="warning"
              role="alert"
              tabIndex={-1}
            >
              <AlertDescription>
                {translate(
                  edits.stale
                    ? "library.suggested.stale"
                    : "library.suggested.unsaved",
                )}
              </AlertDescription>
            </Alert>
          )
          : null}
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">
            {translate("library.suggested.changes")}
          </p>
          {changeLines(shown.changeSummary).map((line) => (
            <ChangeRow
              key={line.kind}
              kind={line.kind}
              items={line.items}
              nameOf={nameOf}
            />
          ))}
        </div>
        {errors.length === 0 ? null : (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">
              {errors.length === 1
                ? translate("library.suggested.problems.one")
                : translate("library.suggested.problems.many", {
                  count: errors.length,
                })}
            </p>
            {errors.map((issue, index) => (
              <p className="text-sm" key={`${issue.path}-${index}`}>
                {issue.message}
              </p>
            ))}
          </div>
        )}
        <p className="text-sm text-foreground/70">
          {translate("library.suggested.explainer")}
        </p>
      </div>
    );
  };
  const refusalText = edits.refusal === null ? null : translate(
    `library.suggested.refusal.${
      edits.refusal === "stale" || edits.refusal === "unsaved"
        ? "blocked"
        : edits.refusal
    }` as never,
  );
  return (
    <EditorPanel
      hideable={false}
      testId="suggested-edit-panel"
      id="editor-step-panel"
      label={translate("library.suggested.title")}
      title={translate("library.suggested.title")}
      lead={edits.pending.length > 1 && edits.position >= 0
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-foreground/70">
              {translate("library.suggested.position", {
                position: edits.position + 1,
                total: edits.pending.length,
              })}
            </p>
            <Button
              variant="ghost"
              disabled={edits.position === 0}
              onClick={() => edits.step(-1)}
            >
              {translate("library.suggested.previous")}
            </Button>
            <Button
              variant="ghost"
              disabled={edits.position === edits.pending.length - 1}
              onClick={() => edits.step(1)}
            >
              {translate("library.suggested.next")}
            </Button>
          </div>
        )
        : undefined}
      footer={
        <div className="flex flex-col gap-2">
          {canManage
            ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="default"
                  disabled={shown === null || edits.deciding === "approve"}
                  aria-busy={edits.deciding === "approve" || undefined}
                  onClick={() => {
                    if (edits.stale || edits.unsaved) {
                      blockedNotice.current?.focus();
                    }
                    edits.decide("approve");
                  }}
                >
                  {edits.deciding === "approve"
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {edits.deciding === "approve"
                    ? translate("library.suggested.applying")
                    : translate("library.suggested.apply")}
                </Button>
                <Button
                  variant="outline"
                  disabled={shown === null || edits.deciding === "reject"}
                  aria-busy={edits.deciding === "reject" || undefined}
                  onClick={() => edits.decide("reject")}
                >
                  {edits.deciding === "reject"
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("library.suggested.reject")}
                </Button>
                <Button variant="ghost" onClick={onClose}>
                  {translate("library.suggested.close")}
                </Button>
              </div>
            )
            : (
              <>
                <p className="text-sm text-foreground/70">
                  {translate("library.suggested.readOnly")}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="ghost" onClick={onClose}>
                    {translate("library.suggested.close")}
                  </Button>
                </div>
              </>
            )}
          {refusalText === null
            ? null
            : (
              <p role="alert" className="text-sm font-medium">
                {refusalText}
                {edits.refusal === "changed"
                  ? (
                    <>
                      {" "}
                      <Button
                        variant="ghost"
                        onClick={edits.reviewAgain}
                      >
                        {translate("library.suggested.reviewAgain")}
                      </Button>
                    </>
                  )
                  : null}
              </p>
            )}
        </div>
      }
    >
      {body()}
    </EditorPanel>
  );
}

const SLOT = "\u0001";

function showStep(id: string) {
  const card = document.querySelector<HTMLElement>(`[data-card="${id}"]`);
  const target = card?.matches("button") ? card : card?.querySelector("button");
  (target ?? card)?.focus();
  card?.scrollIntoView({ block: "nearest" });
}

function ChangeRow(
  { items, kind, nameOf }: {
    readonly items: readonly string[];
    readonly kind: ChangeKind;
    readonly nameOf: (id: string) => string;
  },
) {
  const { translate } = useI18n();
  const key = `library.suggested.line.${kind}` as never;
  if (!NAMED.has(kind)) {
    const text = items.join(", ");
    return (
      <p className="text-sm">{translate(key, { names: text, items: text })}</p>
    );
  }
  const [before, after] = translate(key, { names: SLOT }).split(SLOT);
  return (
    <p className="text-sm">
      {before}
      {items.map((id, index) => (
        <span key={id}>
          {index === 0 ? null : ", "}
          <Button variant="ghost" onClick={() => showStep(id)}>
            {nameOf(id)}
          </Button>
        </span>
      ))}
      {after}
    </p>
  );
}
