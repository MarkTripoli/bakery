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
  danger: "text-destructive",
  success: "text-emerald-600 dark:text-emerald-400",
};

function CodeName({ text }: { text: string }) {
  return (
    <code
      className="ui-data-text rounded-sm bg-muted px-1 font-mono text-[0.92em] text-foreground"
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
      className="ui-session-path inline-flex max-w-full min-w-0 items-baseline align-baseline font-mono text-[0.92em] text-foreground"
      dir="ltr"
      translate="no"
      title={path}
    >
      {folder
        ? (
          <span
            className="ui-session-path__folder min-w-0 overflow-clip text-ellipsis whitespace-nowrap"
            data-rail="truncation-allowed"
          >
            {folder}
          </span>
        )
        : null}
      <span className="ui-session-path__name shrink-0">{name}</span>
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
              "ui-activity-line__icon inline-flex shrink-0 self-center",
              STEP_TONE[tone],
            )}
          >
            <IconGlyph name={step.icon} size="small" />
          </span>
        )
        : null}
      <span
        className={cn(
          "ui-activity-line__text min-w-0 flex-1 !items-baseline !whitespace-normal [overflow-wrap:anywhere]",
          tone === "danger" && "text-destructive",
        )}
      >
        {sentence}
      </span>
      {output
        ? (
          <span className="ui-activity-line__chevron inline-flex shrink-0 self-center text-muted-foreground">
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
            className="ui-activity-line__time shrink-0 text-xs text-muted-foreground tabular-nums"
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
    "ui-activity-line__row flex min-h-8 w-full min-w-0 items-baseline gap-2 text-start text-sm text-foreground";
  const line = (
    <li
      className="ui-activity-line flex flex-col"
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
            className={cn(rowClass, "h-auto justify-start px-1 font-normal")}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {row}
          </Button>
        )
        : <span className={cn(rowClass, "px-1")}>{row}</span>}
      {output && open
        ? (
          <pre
            className="ui-session-thread__terminal mt-1 mb-2 max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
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
      <li className="ui-session-thread__body ps-7 pb-2 text-sm" dir="auto">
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
        "ui-conversation-message",
        `ui-conversation-message--${message.kind}`,
        "flex flex-col gap-1 text-sm",
        card && "rounded-lg border bg-card p-3 text-card-foreground",
      )}
      data-state="sent"
      data-variant={message.kind}
      data-appearance={card ? "card" : "plain"}
      data-ui-component="conversationMessage"
    >
      <header className="flex items-baseline gap-2">
        <strong className="font-medium">{message.author}</strong>
        <time
          className="text-xs text-muted-foreground"
          dateTime={message.timeTitle}
          title={message.timeTitle}
        >
          {message.time}
        </time>
      </header>
      <div className="ui-conversation-message__body flex flex-col gap-1">
        <p className="whitespace-pre-wrap" dir="auto">{message.body}</p>
        {message.receipt
          ? (
            <p className="ui-session-thread__receipt text-xs text-muted-foreground">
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
        "ui-session-thread__turn flex flex-col gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        position >= FAR_TURN_FROM &&
          "[content-visibility:auto] [contain-intrinsic-size:auto_6rem]",
        outlined && "ring-2 ring-primary",
      )}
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
          <p className="ui-session-thread__started text-sm text-muted-foreground">
            {turn.startedLabel}
          </p>
        )
        : null}
      {hasWork
        ? (
          <div className="ui-session-thread__work flex flex-col gap-1">
            {turn.summary
              ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ui-session-thread__summary w-fit justify-start px-1 font-normal text-muted-foreground"
                  aria-expanded={open}
                  aria-controls={workId}
                  onClick={onToggle}
                >
                  <span className="ui-session-thread__chevron inline-flex">
                    <IconGlyph
                      name={open ? "chevron-down" : "chevron-right"}
                      size="small"
                    />
                  </span>
                  <span className="ui-session-thread__summary-text">
                    {turn.summary}
                  </span>
                </Button>
              )
              : null}
            {turn.reason
              ? (
                <p className="ui-session-thread__reason text-sm text-destructive">
                  {turn.reason}
                </p>
              )
              : null}
            {open || !turn.summary
              ? (
                <div id={workId} className="flex flex-col gap-1">
                  <ul className="ui-session-thread__steps flex flex-col">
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
                      <p className="ui-session-thread__usage px-1 text-xs text-muted-foreground">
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
    "ui-session-thread relative flex min-w-0 flex-col gap-4 font-sans text-foreground";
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
        <div ref={bottomRef} className="ui-session-thread__bottom h-px" />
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
            <div className="ui-session-thread__bar flex justify-center">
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
        <div className="ui-session-thread__help absolute end-0 top-0 pointer-coarse:hidden">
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
        <ol className="ui-session-thread__turns flex flex-col gap-4 pe-8">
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
              className={cn(
                "ui-session-thread__end flex items-center gap-2 text-sm",
                end.outcome === "failed"
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
              data-outcome={end.outcome}
            >
              <IconGlyph name={END_ICON[end.outcome]} size="small" />
              <span>{end.label}</span>
              {end.reason
                ? (
                  <span className="ui-session-thread__reason text-muted-foreground">
                    {end.reason}
                  </span>
                )
                : null}
            </div>
          )
          : null}
        <div ref={bottomRef} className="ui-session-thread__bottom h-px" />
        {unseen > 0
          ? (
            <div className="ui-session-thread__jump sticky bottom-2 flex justify-center">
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
