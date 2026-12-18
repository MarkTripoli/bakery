import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { LoaderCircleIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { IconGlyph, type IconGlyphName } from "@/components/icon-glyph";

export type SessionThreadSentence = {
  before: string;
  after: string;
  value?:
    | { kind: "name" | "path"; text: string }
    | { kind: "node"; node: ReactNode };
};

export type SessionThreadStepTone = "neutral" | "danger" | "success";

export type SessionThreadStep = {
  key: string;
  itemId: string;
  icon?: IconGlyphName;
  tone?: SessionThreadStepTone;
  sentence: string | SessionThreadSentence;
  time?: string;
  timeTitle?: string;
  output?: { text: string; defaultOpen: boolean };
  help?: string;
  body?: ReactNode;
};

export type SessionThreadMessage = {
  itemId: string;
  author: string;
  kind: "person" | "agent" | "system";
  time: string;
  timeTitle: string;
  body: string;
  receipt?: string;
};

export type SessionThreadTurn = {
  key: string;
  message?: SessionThreadMessage;
  startedLabel?: string;
  summary?: string;
  defaultOpen: boolean;
  steps: readonly SessionThreadStep[];
  usage?: string;
  reason?: string;
};

export type SessionThreadEnd = {
  outcome: "completed" | "failed" | "cancelled";
  label: string;
  reason?: string;
};

export type SessionThreadViewProps = {
  turns: readonly SessionThreadTurn[];
  end?: SessionThreadEnd;
  labels: {
    jumpToLatest: string;
    loadEarlier: string;
    shortcuts: string;
    shortcutHelp: readonly string[];
  };
  showMore: (hidden: number) => string;
  maxSteps?: number;
  onLoadEarlier?: () => void;
  loadingEarlier?: boolean;
  highlightedItemId?: string;
  empty?: ReactNode;
  children?: ReactNode;
};

const FAR_TURN_FROM = 50;
const OUTLINE_MS = 2_500;

const STEP_TONE: Record<SessionThreadStepTone, string> = {
  neutral: "text-muted-foreground",
  danger: "text-(--status-red)",
  success: "text-(--status-green)",
};

function CodeName({ text }: { text: string }) {
  return (
    <code
      className="inline max-w-full min-w-0 rounded-sm bg-muted px-1 [font:var(--type-data)] text-(--ink-primary) tabular-nums wrap-anywhere"
      data-part="data-text"
      dir="ltr"
      translate="no"
    >
      {text}
    </code>
  );
}

function PathText({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash + 1);
  const name = slash < 0 ? path : path.slice(slash + 1);
  return (
    <span
      className="inline-flex max-w-full min-w-0 flex-[1_1_96px] items-baseline align-bottom whitespace-nowrap [font:var(--type-data)] text-foreground"
      data-part="path"
      dir="ltr"
      translate="no"
      title={path}
    >
      {folder
        ? (
          <span
            className="min-w-0 flex-[0_1_auto] overflow-hidden text-ellipsis whitespace-nowrap"
            data-rail="truncation-allowed"
          >
            {folder}
          </span>
        )
        : null}
      <span className="flex-none">{name}</span>
    </span>
  );
}

function Sentence({ sentence }: { sentence: string | SessionThreadSentence }) {
  if (typeof sentence === "string") return <>{sentence}</>;
  const { before, after, value } = sentence;
  return (
    <>
      {before}
      {value?.kind === "name"
        ? <CodeName text={value.text} />
        : value?.kind === "path"
        ? <PathText path={value.text} />
        : value?.kind === "node"
        ? value.node
        : null}
      {after}
    </>
  );
}

function StepLine({ step }: { step: SessionThreadStep }) {
  const [open, setOpen] = useState(step.output?.defaultOpen ?? false);
  const output = step.output;
  const tone = step.tone ?? "neutral";
  const sentence = step.help
    ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Sentence sentence={step.sentence} />
          </span>
        </TooltipTrigger>
        <TooltipContent>{step.help}</TooltipContent>
      </Tooltip>
    )
    : <Sentence sentence={step.sentence} />;
  const row = (
    <>
      {step.icon
        ? (
          <span
            className={cn(
              "inline-flex flex-none self-center",
              STEP_TONE[tone],
            )}
            data-part="icon"
          >
            <IconGlyph name={step.icon} size="small" />
          </span>
        )
        : null}
      <span
        className={cn(
          "min-w-0 flex-[0_1_auto] !items-baseline !whitespace-normal wrap-anywhere has-[[data-part=path]]:flex has-[[data-part=path]]:flex-[1_1_96px] has-[[data-part=path]]:flex-wrap has-[[data-part=path]]:gap-1",
          tone === "danger" && "text-destructive",
        )}
      >
        {sentence}
      </span>
      {output
        ? (
          <span className="inline-flex flex-none self-center text-(--ink-muted)">
            <IconGlyph
              name={open ? "chevron-down" : "chevron-right"}
              size="small"
            />
          </span>
        )
        : null}
      {step.time
        ? (
          <time
            className="ms-auto min-w-12 flex-none text-end whitespace-nowrap [font:var(--text-small)] text-(--ink-secondary) tabular-nums"
            data-part="time"
            dateTime={step.timeTitle}
            title={step.timeTitle}
          >
            {step.time}
          </time>
        )
        : null}
    </>
  );
  const rowClass =
    "box-border flex min-h-7 w-full min-w-0 flex-wrap items-center gap-2 rounded-(--radius-sm) border-0 bg-transparent p-1 text-start [font:var(--text-small)] text-(--ink-secondary) group-data-[tone=danger]/line:text-(--ink-primary) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) pointer-coarse:min-h-(--target-coarse)";
  const line = (
    <li
      className="group/line m-0 flex list-none flex-col"
      data-tone={tone}
      data-variant={tone}
      data-state={output ? (open ? "expanded" : "collapsed") : undefined}
      data-ui-component="activityLine"
      data-item-id={step.itemId}
    >
      {output
        ? (
          <Button
            type="button"
            variant="ghost"
            className={cn(
              rowClass,
              "h-auto cursor-pointer justify-start font-normal hover:bg-(--bg-subtle) hover:text-(--ink-primary)",
            )}
            data-part="row"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {row}
          </Button>
        )
        : <span className={rowClass} data-part="row">{row}</span>}
      {output && open
        ? (
          <pre
            className="mt-1 mb-2 ms-6 box-border max-h-60 overflow-auto rounded-(--radius-md) border border-(--border-hairline) bg-(--bg-subtle) p-3 [font:var(--type-data)] whitespace-pre-wrap wrap-anywhere text-(--ink-primary) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) focus-visible:ring-3 focus-visible:ring-ring/50"
            data-part="terminal"
            dir="ltr"
            translate="no"
            tabIndex={0}
          >
            {output.text}
          </pre>
        )
        : null}
    </li>
  );
  return step.body === undefined ? line : (
    <>
      {line}
      <li
        className="ms-6 mb-2 min-w-0 ps-7 pb-2 text-sm wrap-anywhere"
        dir="auto"
      >
        {step.body}
      </li>
    </>
  );
}

function MessageView({ message }: { message: SessionThreadMessage }) {
  const card = message.kind === "person";
  return (
    <article
      className={cn(
        "flex flex-col gap-1 [font:var(--text-body)] text-(--ink-primary)",
        card
          ? "rounded-(--radius-md) border border-(--border-hairline) bg-(--bg-workspace) px-4 py-3 in-data-[slot=task-run]:ms-auto in-data-[slot=task-run]:w-fit in-data-[slot=task-run]:max-w-[80%] in-data-[slot=task-run]:rounded-(--radius-sheet) in-data-[slot=task-run]:border-0 in-data-[slot=task-run]:bg-(--muted)"
          : "p-0",
      )}
      data-state="sent"
      data-variant={message.kind}
      data-appearance={card ? "card" : "plain"}
      data-ui-component="conversationMessage"
    >
      <header
        className={cn(
          "flex flex-wrap items-center gap-2 *:min-w-0 *:wrap-anywhere",
          card ? "justify-between" : "justify-start",
        )}
      >
        <strong
          className={card ? "font-medium" : "[font:var(--text-small-medium)]"}
        >
          {message.author}
        </strong>
        <time
          className="[font:var(--text-small)] text-(--ink-secondary)"
          dateTime={message.timeTitle}
          title={message.timeTitle}
        >
          {message.time}
        </time>
      </header>
      <div
        className={cn(
          "mt-3 flex flex-col gap-1 wrap-anywhere",
          !card && "max-w-(--layout-measure-prose)",
        )}
      >
        <p className="whitespace-pre-wrap" dir="auto">{message.body}</p>
        {message.receipt
          ? (
            <p className="mt-2 mb-0 [font:var(--text-small)] text-(--ink-secondary)">
              {message.receipt}
            </p>
          )
          : null}
      </div>
    </article>
  );
}

function TurnView(
  {
    maxSteps,
    onShowAll,
    onToggle,
    open,
    outlined,
    position,
    showAll,
    showMore,
    turn,
  }: {
    maxSteps: number;
    onShowAll: () => void;
    onToggle: () => void;
    open: boolean;
    outlined: boolean;
    position: number;
    showAll: boolean;
    showMore: (hidden: number) => string;
    turn: SessionThreadTurn;
  },
) {
  const workId = useId();
  const message = turn.message;
  const hasWork = turn.steps.length > 0 || turn.usage !== undefined;
  const visible = showAll ? turn.steps : turn.steps.slice(0, maxSteps);
  return (
    <li
      className={cn(
        "flex flex-col gap-2 rounded-(--radius-md) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) focus-visible:ring-3 focus-visible:ring-ring/50",
        position >= FAR_TURN_FROM &&
          "[content-visibility:auto] [contain-intrinsic-size:auto_var(--space-16)]",
        outlined &&
          "ring-2 ring-primary outline-2 -outline-offset-2 outline-(--accent)",
      )}
      data-part="turn"
      data-position={position < FAR_TURN_FROM ? "near" : "far"}
      data-turn={turn.key}
      data-highlighted={outlined ? "true" : undefined}
      data-item-id={message?.itemId}
      id={message ? `feed-${message.itemId}` : undefined}
      tabIndex={-1}
    >
      {message
        ? <MessageView message={message} />
        : turn.startedLabel
        ? (
          <p className="m-0 [font:var(--text-small)] text-(--ink-secondary)">
            {turn.startedLabel}
          </p>
        )
        : null}
      {hasWork
        ? (
          <div className="ms-2 mt-2 flex flex-col gap-1 border-s border-(--border-hairline) ps-3 in-data-[slot=task-run]:ms-0 in-data-[slot=task-run]:border-s-0 in-data-[slot=task-run]:ps-0">
            {turn.summary
              ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="flex min-h-7 w-fit cursor-pointer items-center justify-start gap-2 rounded-(--radius-sm) border-0 bg-transparent px-1 text-start [font:var(--text-small)] text-(--ink-secondary) hover:bg-(--bg-subtle) hover:text-(--ink-primary) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) pointer-coarse:min-h-(--target-coarse)"
                  data-part="summary"
                  aria-expanded={open}
                  aria-controls={workId}
                  onClick={onToggle}
                >
                  <span className="inline-flex text-(--ink-muted)">
                    <IconGlyph
                      name={open ? "chevron-down" : "chevron-right"}
                      size="small"
                    />
                  </span>
                  <span className="min-w-0 wrap-anywhere">
                    {turn.summary}
                  </span>
                </Button>
              )
              : null}
            {turn.reason
              ? (
                <p className="m-0 px-1 [font:var(--text-small)] text-(--status-red) wrap-anywhere">
                  {turn.reason}
                </p>
              )
              : null}
            {open || !turn.summary
              ? (
                <div id={workId} className="flex flex-col gap-1">
                  <ul className="m-0 flex list-none flex-col p-0">
                    {visible.map((step) => (
                      <StepLine key={step.key} step={step} />
                    ))}
                  </ul>
                  {!showAll && turn.steps.length > maxSteps
                    ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="w-fit"
                        onClick={onShowAll}
                      >
                        {showMore(turn.steps.length - maxSteps)}
                      </Button>
                    )
                    : null}
                  {turn.usage
                    ? (
                      <p
                        className="mt-1 mb-0 px-1 [font:var(--text-small)] text-(--ink-secondary) tabular-nums"
                        data-part="usage"
                      >
                        {turn.usage}
                      </p>
                    )
                    : null}
                </div>
              )
              : null}
          </div>
        )
        : null}
    </li>
  );
}

const END_ICON = {
  completed: "check",
  failed: "close",
  cancelled: "caution",
} as const satisfies Record<SessionThreadEnd["outcome"], IconGlyphName>;

export function SessionThreadView(
  {
    children,
    empty,
    end,
    highlightedItemId,
    labels,
    loadingEarlier,
    maxSteps = 30,
    onLoadEarlier,
    showMore,
    turns,
  }: SessionThreadViewProps,
) {
  const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>(
    {},
  );
  const [outlined, setOutlined] = useState<string | undefined>(
    highlightedItemId,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const count = turns.reduce((total, turn) => total + 1 + turn.steps.length, 0);
  const seen = useRef(count);
  const [unseen, setUnseen] = useState(0);

  const openOf = useCallback(
    (turn: SessionThreadTurn) => folds[turn.key] ?? turn.defaultOpen,
    [folds],
  );
  const contains = (turn: SessionThreadTurn, itemId: string) =>
    turn.message?.itemId === itemId ||
    turn.steps.some((step) => step.itemId === itemId);

  useEffect(() => {
    if (!highlightedItemId) return;
    const turn = turns.find((candidate) =>
      contains(candidate, highlightedItemId)
    );
    if (!turn) return;
    setFolds((current) => ({ ...current, [turn.key]: true }));
    setOutlined(highlightedItemId);
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-item-id="${CSS.escape(highlightedItemId)}"]`,
    );
    target?.scrollIntoView({ block: "center" });
    const timer = setTimeout(() => setOutlined(undefined), OUTLINE_MS);
    return () => clearTimeout(timer);
  }, [highlightedItemId, turns]);

  useEffect(() => {
    const target = bottomRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting);
      setAtBottom(visible);
      if (visible) {
        seen.current = count;
        setUnseen(0);
      }
    }, { threshold: 0 });
    observer.observe(target);
    return () => observer.disconnect();
  }, [count]);
  useEffect(() => {
    if (count === seen.current) return;
    if (atBottom) {
      bottomRef.current?.scrollIntoView({ block: "end" });
      seen.current = count;
    } else if (count > seen.current) {
      setUnseen(count - seen.current);
    }
  }, [count, atBottom]);
  const jumpToLatest = useCallback(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
    seen.current = count;
    setUnseen(0);
  }, [count]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey
      ) return;
      const root = rootRef.current;
      const target = event.target as HTMLElement | null;
      if (!root || !target || !root.contains(target)) return;
      if (target.closest("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      const nodes = [...root.querySelectorAll<HTMLElement>("[data-turn]")];
      const at = nodes.findIndex((node) => node.contains(target));
      if (event.key === "j" || event.key === "J") {
        event.preventDefault();
        nodes[Math.min(nodes.length - 1, at + 1)]?.focus();
      } else if (event.key === "k" || event.key === "K") {
        event.preventDefault();
        nodes[Math.max(0, at - 1)]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        jumpToLatest();
        nodes.at(-1)?.focus({ preventScroll: true });
      } else if (event.key === "Enter" && at >= 0 && target === nodes[at]) {
        event.preventDefault();
        const turn = turns[at];
        if (turn) {
          setFolds((current) => ({
            ...current,
            [turn.key]: !(current[turn.key] ?? turn.defaultOpen),
          }));
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [jumpToLatest, turns]);

  const state = turns.length === 0
    ? "empty"
    : end
    ? (end.outcome === "failed" ? "failed" : "finished")
    : "running";
  const rootClass =
    "relative flex w-full min-w-0 flex-col gap-4 font-sans text-foreground";
  if (turns.length === 0 && empty) {
    return (
      <div
        className={rootClass}
        data-ui-component="sessionThread"
        data-variant="default"
        data-state={state}
        data-empty="true"
        ref={rootRef}
      >
        {empty}
        <div ref={bottomRef} className="h-px" />
        {children}
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div
        className={rootClass}
        data-ui-component="sessionThread"
        data-variant="default"
        data-state={state}
        ref={rootRef}
      >
        {onLoadEarlier
          ? (
            <div
              className="flex items-center justify-between"
              data-part="bar"
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-busy={loadingEarlier || undefined}
                disabled={loadingEarlier}
                onClick={onLoadEarlier}
              >
                {loadingEarlier
                  ? (
                    <LoaderCircleIcon
                      aria-hidden="true"
                      className="animate-spin"
                    />
                  )
                  : null}
                {labels.loadEarlier}
              </Button>
            </div>
          )
          : null}
        <div
          className="absolute end-0 top-0 pointer-coarse:hidden"
          data-part="help"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={labels.shortcuts}
                className="text-muted-foreground"
              >
                <IconGlyph name="question" size="small" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{labels.shortcutHelp.join(" · ")}</TooltipContent>
          </Tooltip>
        </div>
        <ol className="m-0 flex list-none flex-col gap-5 p-0 [&>[data-part=turn]:first-child_header]:pe-8 pointer-coarse:[&>[data-part=turn]:first-child_header]:pe-0">
          {turns.map((turn, index) => (
            <TurnView
              key={turn.key}
              turn={turn}
              position={index}
              maxSteps={maxSteps}
              showMore={showMore}
              open={openOf(turn)}
              onToggle={() =>
                setFolds((current) => ({
                  ...current,
                  [turn.key]: !(current[turn.key] ?? turn.defaultOpen),
                }))}
              showAll={expanded[turn.key] === true}
              onShowAll={() =>
                setExpanded((current) => ({ ...current, [turn.key]: true }))}
              outlined={outlined !== undefined && contains(turn, outlined)}
            />
          ))}
        </ol>
        {end
          ? (
            <div
              className="flex flex-wrap items-center gap-2 border-t border-(--border-hairline) pt-3 [font:var(--text-small)] text-(--ink-primary) data-[outcome=cancelled]:[&_svg]:text-(--ink-secondary) data-[outcome=completed]:[&_svg]:text-(--status-green) data-[outcome=failed]:[&_svg]:text-(--status-red)"
              data-outcome={end.outcome}
              data-part="end"
            >
              <IconGlyph name={END_ICON[end.outcome]} size="small" />
              <span>{end.label}</span>
              {end.reason
                ? (
                  <span className="m-0 px-1 text-(--ink-secondary) wrap-anywhere">
                    {end.reason}
                  </span>
                )
                : null}
            </div>
          )
          : null}
        <div ref={bottomRef} className="h-px" />
        {unseen > 0
          ? (
            <div className="sticky bottom-0 z-(--layer-sticky) flex justify-center bg-(--bg-workspace) py-4">
              <Button type="button" variant="secondary" onClick={jumpToLatest}>
                <IconGlyph name="chevron-down" size="small" />
                {labels.jumpToLatest}
              </Button>
            </div>
          )
          : null}
        {children}
      </div>
    </TooltipProvider>
  );
}
