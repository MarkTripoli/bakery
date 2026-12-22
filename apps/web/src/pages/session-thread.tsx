import { type ReactNode, useMemo } from "react";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  type SessionThreadStep as SessionThreadStepView,
  type SessionThreadTurn as SessionThreadTurnView,
  SessionThreadView,
} from "@/components/session-thread-view";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useMarkdownLabels } from "../app/text-content.ts";
import {
  type MarkdownLabels,
  MarkdownPreview,
} from "../components/markdown-preview.tsx";
import { durationText } from "./task-timeline.ts";
import { ReasoningBlock } from "./task-conversation/ReasoningBlock.tsx";
import {
  archiveCounts,
  buildSessionThread,
  emptyThreadCopy,
  formatUsage,
  MAX_STEP_LINES,
  opensByDefault,
  relativeTime,
  type SessionFeedItem,
  type SessionStep,
  type SessionTurn,
  type StepReasoning,
  withArchivedOutput,
} from "./session-thread-model.ts";

export type { SessionFeedItem } from "./session-thread-model.ts";
export type SessionThreadItem = SessionFeedItem;

/** An invisible marker that lets a translated sentence carry a data part. */
const SLOT = "\u2063";

const NO_ARCHIVED_OUTPUT: readonly SessionStep[] = [];

type Translate = ReturnType<typeof useI18n>["translate"];

/** A translated sentence split around its one placeholder. */
function around(sentence: string): { before: string; after: string } {
  const [before, after] = sentence.split(SLOT);
  return { before, after: after ?? "" };
}

const STATUS_WORDS = {
  starting: "session.thread.statusName.starting",
  active: "session.thread.statusName.active",
  waiting: "session.thread.statusName.waiting",
} as const;

function withReasoning(
  reasoning: StepReasoning | null | undefined,
  body: ReactNode,
): ReactNode {
  if (!reasoning) return body;
  return (
    <div className="flex flex-col gap-2">
      <ReasoningBlock
        text={reasoning.text}
        durationMs={reasoning.durationMs}
      />
      {body}
    </div>
  );
}

function stepView(
  step: SessionStep,
  context: {
    live: boolean;
    clock: Date;
    locale: string | undefined;
    translate: Translate;
    renderArtifact: SessionThreadProps["renderArtifact"];
    markdownLabels: MarkdownLabels;
  },
): SessionThreadStepView {
  const { clock, locale, markdownLabels, renderArtifact, translate } = context;
  const time = relativeTime(step.occurredAt, locale, clock);
  const common = {
    key: step.id,
    itemId: step.id,
    time: time.label,
    timeTitle: time.exact,
  };
  switch (step.kind) {
    case "tool": {
      const failed = step.phase === "failed";
      const key = failed
        ? "session.thread.tool.failed"
        : step.phase === "started"
        ? "session.thread.tool.running"
        : "session.thread.tool.ran";
      return {
        ...common,
        icon: failed ? "close" : "terminal",
        tone: failed ? "danger" : "neutral",
        sentence: {
          ...around(translate(key, { name: SLOT })),
          value: { kind: "name", text: step.name },
        },
      };
    }
    case "file": {
      const key = step.change === "created"
        ? "session.thread.file.created"
        : step.change === "deleted"
        ? "session.thread.file.deleted"
        : step.change === "renamed"
        ? "session.thread.file.renamed"
        : "session.thread.file.edited";
      return {
        ...common,
        icon: "file",
        sentence: {
          ...around(translate(key, { path: SLOT })),
          value: { kind: "path", text: step.path },
        },
      };
    }
    case "output":
      return {
        ...common,
        icon: step.errors ? "close" : "terminal",
        tone: step.errors ? "danger" : "neutral",
        sentence: translate(
          step.errors ? "session.thread.outputErrors" : "session.thread.output",
          { n: step.lines },
        ),
        output: { text: step.text, defaultOpen: step.errors },
      };
    case "artifact": {
      const link = renderArtifact
        ? renderArtifact({ artifactId: step.artifactId, name: step.name })
        : null;
      return {
        ...common,
        icon: "document",
        sentence: {
          ...around(
            translate("session.thread.artifact", {
              name: SLOT,
              version: String(step.version ?? ""),
            }),
          ),
          value: link
            ? { kind: "node", node: link }
            : { kind: "name", text: step.name },
        },
      };
    }
    case "status":
      return {
        ...common,
        icon: "info",
        sentence: translate("session.thread.status.changed", {
          status: translate(STATUS_WORDS[step.status]),
        }),
      };
    case "redacted":
      return {
        ...common,
        icon: "lock",
        sentence: translate("session.thread.redacted"),
        help: translate("session.thread.redactedHelp"),
      };
    case "said":
      return {
        ...common,
        icon: "person",
        sentence: translate("session.thread.agent"),
        body: withReasoning(
          step.reasoning,
          <MarkdownPreview text={step.text} labels={markdownLabels} />,
        ),
      };
    case "reasoning":
      return {
        ...common,
        icon: "person",
        sentence: translate("session.thread.agent"),
        body: (
          <ReasoningBlock
            text={step.reasoning.text}
            durationMs={step.reasoning.durationMs}
            live={context.live}
          />
        ),
      };
    case "used": {
      const sentence = around(
        translate("session.thread.archive.used", { tool: SLOT }),
      );
      return {
        ...common,
        icon: "terminal",
        sentence: {
          ...sentence,
          after: step.target === null
            ? sentence.after
            : `${sentence.after} ${step.target}`,
          value: { kind: "name", text: step.tool },
        },
        output: { text: step.detail, defaultOpen: false },
      };
    }
    case "result":
      return {
        ...common,
        icon: step.failed ? "close" : "check",
        tone: step.failed ? "danger" : "neutral",
        sentence: translate(
          step.failed
            ? "session.thread.archive.resultFailed"
            : "session.thread.archive.result",
        ),
        body: withReasoning(
          step.reasoning,
          <MarkdownPreview text={step.text} labels={markdownLabels} />,
        ),
      };
    case "unreadable":
      return {
        ...common,
        icon: "alert",
        sentence: translate("session.thread.archive.unreadable"),
      };
  }
}

function summaryOf(turn: SessionTurn, translate: Translate): string {
  const parts: string[] = [];
  if (turn.counts.steps > 0) {
    parts.push(
      translate("session.thread.summary.steps", { n: turn.counts.steps }),
    );
  }
  if (turn.counts.files > 0) {
    parts.push(
      translate("session.thread.summary.files", { n: turn.counts.files }),
    );
  }
  if (turn.counts.failed > 0) {
    parts.push(
      translate("session.thread.summary.failed", { n: turn.counts.failed }),
    );
  }
  return new Intl.ListFormat(undefined, { style: "short", type: "unit" })
    .format(parts);
}

function archiveSummary(
  turn: SessionTurn,
  durationMs: number | null,
  translate: Translate,
): string {
  const counts = archiveCounts(turn.steps);
  return durationMs === null
    ? translate("session.thread.archive.summaryNoTime", {
      n: counts.messages,
      m: counts.tools,
    })
    : translate("session.thread.archive.summary", {
      n: counts.messages,
      m: counts.tools,
      duration: durationText(translate, durationMs),
    });
}

export type SessionThreadProps = {
  items: readonly SessionThreadItem[];
  archivedOutput?: readonly SessionStep[];
  archivedDurationMs?: number | null;
  failedReason?: string;
  /** The session is running: its newest turn opens its work. */
  running?: boolean;
  /** The session's own status; a failed one is said by the now line, not twice. */
  sessionStatus?: string;
  /** The thread starts partway through the session: older events are not held. */
  truncated?: boolean;
  /** Present when earlier history exists. */
  onLoadEarlier?: () => void;
  loadingEarlier?: boolean;
  /** Rendered after the thread: what is happening now. */
  now?: ReactNode;
  /** Deep-linked item, opened and outlined once so a shared link lands somewhere visible. */
  highlightedItemId?: string;
  /** How an artifact line links to the artifact; the name alone when absent. */
  renderArtifact?: (
    artifact: { artifactId: string; name: string },
  ) => ReactNode;
};

function usageArgs(locale: string | undefined, turn: SessionTurn) {
  const usage = formatUsage(locale, turn.usage!);
  return { in: usage.inputTokens, out: usage.outputTokens, cost: usage.cost };
}

export function SessionThread(
  {
    archivedOutput = NO_ARCHIVED_OUTPUT,
    archivedDurationMs = null,
    failedReason,
    highlightedItemId,
    items,
    loadingEarlier,
    now,
    onLoadEarlier,
    renderArtifact,
    running = false,
    sessionStatus,
    truncated = false,
  }: SessionThreadProps,
) {
  const { locale, translate } = useI18n();
  const kept = useMemo(() => buildSessionThread(items), [items]);
  const model = useMemo(
    () => withArchivedOutput(kept, archivedOutput),
    [kept, archivedOutput],
  );
  const archiveShown = model !== kept;
  const markdownLabels = useMarkdownLabels();
  const clock = useMemo(() => new Date(), [items]);
  const turns = useMemo<SessionThreadTurnView[]>(
    () =>
      model.turns.map((turn, index) => {
        const message = turn.message;
        const authorKind = message?.message?.authorKind ?? "agent";
        const time = message
          ? relativeTime(message.occurredAt, locale, clock)
          : null;
        return {
          key: message?.id ?? `lead-${index}`,
          message: message && time
            ? {
              itemId: message.id,
              author: authorKind === "person"
                ? translate("session.thread.you")
                : authorKind === "system"
                ? translate("session.thread.system")
                : translate("session.thread.agent"),
              kind: authorKind,
              time: time.label,
              timeTitle: time.exact,
              body: message.message?.body ?? "",
              receipt: turn.receipt
                ? translate("session.thread.delivered")
                : undefined,
            }
            : undefined,
          startedLabel: message ? undefined : translate(
            truncated
              ? "session.thread.earlierHidden"
              : "session.thread.started",
          ),
          summary: archiveShown
            ? archiveSummary(turn, archivedDurationMs, translate)
            : summaryOf(turn, translate) || undefined,
          defaultOpen: opensByDefault(
            turn,
            index === model.turns.length - 1,
            running,
            archiveShown,
          ),
          steps: turn.steps.map((step, at) =>
            stepView(step, {
              live: running && index === model.turns.length - 1 &&
                at === turn.steps.length - 1,
              clock,
              locale,
              translate,
              renderArtifact,
              markdownLabels,
            })
          ),
          reason: archiveShown ? failedReason : undefined,
          usage: turn.usage
            ? translate("session.thread.usage", usageArgs(locale, turn))
            : undefined,
        };
      }),
    [
      model,
      archiveShown,
      archivedDurationMs,
      failedReason,
      markdownLabels,
      locale,
      clock,
      translate,
      running,
      renderArtifact,
      truncated,
    ],
  );
  const end = model.end &&
      !(model.end.outcome === "failed" && sessionStatus === "failed")
    ? {
      outcome: model.end.outcome,
      label: translate(`session.thread.end.${model.end.outcome}`),
      reason: model.end.reason ?? undefined,
    }
    : undefined;
  const emptyCopy = emptyThreadCopy(sessionStatus);
  return (
    <SessionThreadView
      turns={turns}
      end={end}
      empty={
        <Empty
          className="gap-3 p-6 md:p-6"
          data-state="empty"
          data-ui-component="emptyState"
        >
          <EmptyHeader>
            <EmptyTitle className="text-sm">
              {translate(emptyCopy.title)}
            </EmptyTitle>
            {emptyCopy.body
              ? <EmptyDescription>{translate(emptyCopy.body)}</EmptyDescription>
              : null}
            {failedReason !== undefined && sessionStatus === "failed"
              ? (
                <EmptyDescription data-thread-failure="">
                  {failedReason}
                </EmptyDescription>
              )
              : null}
          </EmptyHeader>
        </Empty>
      }
      maxSteps={MAX_STEP_LINES}
      showMore={(hidden) => translate("session.thread.showMore", { n: hidden })}
      labels={{
        jumpToLatest: translate("session.thread.jumpToLatest"),
        loadEarlier: translate("session.feed.loadEarlier"),
        shortcuts: translate("session.thread.shortcuts"),
        shortcutHelp: (["next", "previous", "open", "end"] as const).map((
          name,
        ) => translate(`session.thread.shortcut.${name}`)),
      }}
      onLoadEarlier={onLoadEarlier}
      loadingEarlier={loadingEarlier}
      highlightedItemId={highlightedItemId}
    >
      {now}
    </SessionThreadView>
  );
}
