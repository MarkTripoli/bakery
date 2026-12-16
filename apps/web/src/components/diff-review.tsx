import { memo, useEffect, useRef, useState } from "react";
import {
  DIFF_SIGNS,
  type DiffPosition,
  type DiffReviewFile,
  type DiffReviewLabels,
  type DiffReviewLine,
  isolatePath,
  markedNodes,
  markInvisible,
} from "@bakery/ui";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

type CountFormat = (value: number) => string;

const LINE_PAGE = 2000;
const FILE_PAGE = 100;

const IN_TOOL_PANEL_SELECT =
  "hidden max-[743px]:grid in-data-[ui-region=tool-panel]:grid";
const IN_TOOL_PANEL_FILES =
  "max-[743px]:hidden in-data-[ui-region=tool-panel]:hidden";

function Counts(
  { file, format }: {
    readonly file: DiffReviewFile;
    readonly format: CountFormat;
  },
) {
  if (file.countsNote !== undefined) {
    return (
      <span data-slot="diff-status" className="text-xs text-muted-foreground">
        {file.countsNote}
      </span>
    );
  }
  return file.counts === undefined ? null : (
    <span
      data-slot="diff-counts"
      dir="ltr"
      className="inline-flex gap-2 text-xs tabular-nums"
    >
      <span
        data-change="added"
        className="text-emerald-700 dark:text-emerald-400"
      >
        {DIFF_SIGNS.added}
        {format(file.counts.added)}
      </span>
      <span data-change="removed" className="text-red-700 dark:text-red-400">
        {DIFF_SIGNS.removed}
        {format(file.counts.removed)}
      </span>
    </span>
  );
}

function Status({ children }: { readonly children: string }) {
  return (
    <span data-slot="diff-status" className="text-xs text-muted-foreground">
      {children}
    </span>
  );
}

function optionLabel(file: DiffReviewFile, format: CountFormat): string {
  const slash = file.path.lastIndexOf("/");
  const name = file.path.slice(slash + 1);
  const folder = slash > 0 ? file.path.slice(0, slash) : "";
  return [
    name === "" ? isolatePath(file.path) : isolatePath(name),
    name === "" ? "" : folder === "" ? "" : isolatePath(folder),
    file.counts === undefined
      ? ""
      : `\u2066${DIFF_SIGNS.added}${
        format(file.counts.added)
      } ${DIFF_SIGNS.removed}${format(file.counts.removed)}\u2069`,
    file.countsNote,
    file.status,
  ].filter(Boolean).join(" · ");
}

type LinesProps = {
  readonly lines: readonly DiffReviewLine[];
  readonly labels: DiffReviewLabels;
};

const ROW_TONE: Record<DiffReviewLine["kind"], string> = {
  added: "bg-emerald-500/10",
  removed: "bg-red-500/10",
  hunk: "bg-muted text-foreground/75",
  note: "text-foreground/75",
  context: "",
};

const SIGN_TONE: Record<DiffReviewLine["kind"], string> = {
  added: "text-emerald-700 dark:text-emerald-400",
  removed: "text-red-700 dark:text-red-400",
  hunk: "",
  note: "",
  context: "",
};

const CELL =
  "px-2 text-start align-top whitespace-pre-wrap [overflow-wrap:anywhere] [tab-size:2rem]";

const NUMBER =
  "w-0 px-2 text-end align-top whitespace-nowrap text-foreground/70 select-none";

const Lines = memo(function Lines(
  { lines, shown, labels }: LinesProps & { readonly shown: number },
) {
  return (
    <table
      data-slot="diff-lines"
      dir="ltr"
      className="w-full border-collapse font-mono text-xs [font-variant-ligatures:none]"
    >
      <thead className="sr-only">
        <tr>
          <th scope="col">{labels.oldLine}</th>
          <th scope="col">{labels.newLine}</th>
          <th scope="col">{labels.change}</th>
        </tr>
      </thead>
      <tbody>
        {lines.slice(0, shown).map((line, index) => (
          <tr
            data-change={line.kind}
            key={index}
            className={ROW_TONE[line.kind]}
          >
            {line.kind === "hunk" || line.kind === "note"
              ? <td colSpan={3} className={CELL}>{markedNodes(line.text)}</td>
              : (
                <>
                  <td className={NUMBER}>{line.oldNumber}</td>
                  <td className={NUMBER}>{line.newNumber}</td>
                  <td className={CELL}>
                    <span
                      data-slot="diff-line"
                      className="grid grid-cols-[auto_minmax(0,1fr)] gap-2"
                    >
                      <span
                        aria-hidden="true"
                        data-slot="diff-sign"
                        className={cn(
                          "whitespace-nowrap select-none",
                          SIGN_TONE[line.kind],
                        )}
                      >
                        {DIFF_SIGNS[line.kind]}
                      </span>
                      {line.kind === "context"
                        ? null
                        : (
                          <span className="sr-only select-none">
                            {labels[line.kind]}
                          </span>
                        )}
                      <code className="[overflow-wrap:anywhere]">
                        {indented(line.text)}
                      </code>
                    </span>
                  </td>
                </>
              )}
          </tr>
        ))}
      </tbody>
    </table>
  );
});

function indented(text: string) {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? "";
  return (
    <>
      {indent !== "" && (
        <span data-slot="diff-indent" className="whitespace-pre">
          {indent}
        </span>
      )}
      {markedNodes(text.slice(indent.length))}
    </>
  );
}

function PagedLines({ lines, labels }: LinesProps) {
  const [shown, setShown] = useState(LINE_PAGE);
  return (
    <>
      <Lines labels={labels} lines={lines} shown={shown} />
      {shown < lines.length && (
        <Button
          className="mt-2 self-start pointer-coarse:h-11"
          onClick={(event) => {
            if (shown + LINE_PAGE >= lines.length) {
              event.currentTarget.closest<HTMLElement>("[tabindex]")?.focus({
                preventScroll: true,
              });
            }
            setShown(shown + LINE_PAGE);
          }}
          variant="outline"
        >
          {labels.moreLines}
        </Button>
      )}
    </>
  );
}

type FocusAfterReveal = {
  readonly container: "list" | "select";
  readonly position: number;
};

export function DiffReview(
  { files, labels, formatCount = String, initial, onPositionChange }: {
    readonly files: readonly DiffReviewFile[];
    readonly labels: DiffReviewLabels;
    readonly formatCount?: CountFormat;
    readonly initial?: DiffPosition;
    readonly onPositionChange?: (position: DiffPosition) => void;
  },
) {
  const [chosen, setChosen] = useState(initial?.file ?? 0);
  const restoreScroll = useRef(initial?.scroll ?? 0);
  const [revealed, setRevealed] = useState(FILE_PAGE);
  const [announced, setAnnounced] = useState("");
  const [focusAfter, setFocusAfter] = useState<FocusAfterReveal | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const selectRef = useRef<HTMLDivElement>(null);
  const index = chosen < files.length ? chosen : 0;
  const file = files[index];
  const listed = files.slice(0, Math.max(revealed, index + 1));
  useEffect(() => {
    if (focusAfter === null) return;
    const target = focusAfter.container === "list"
      ? listRef.current?.querySelector<HTMLElement>(
        `[data-position="${focusAfter.position}"]`,
      )
      : selectRef.current?.querySelector<HTMLElement>("select");
    target?.focus();
    setFocusAfter(null);
  }, [focusAfter]);
  if (file === undefined) return null;
  const choose = (position: number) => {
    setChosen(position);
    restoreScroll.current = 0;
    onPositionChange?.({ file: position, scroll: 0 });
    setAnnounced(files[position]?.announcement ?? "");
  };
  const revealMore = (container: FocusAfterReveal["container"]) => {
    setFocusAfter({ container, position: listed.length });
    setRevealed(listed.length + FILE_PAGE);
  };
  const moreFiles = (container: FocusAfterReveal["container"]) =>
    listed.length < files.length && (
      <div
        data-slot="diff-more-files"
        className="mt-2 flex flex-wrap items-center gap-2"
      >
        <span className="text-xs text-muted-foreground">
          {labels.filesShown(
            formatCount(listed.length),
            formatCount(files.length),
          )}
        </span>
        <Button
          className="pointer-coarse:h-11"
          onClick={() => revealMore(container)}
          size="sm"
          variant="ghost"
        >
          {labels.moreFiles}
        </Button>
      </div>
    );
  return (
    <div
      data-slot="diff-review"
      className="grid min-h-0 min-w-0 flex-[1_1_0] grid-cols-[minmax(0,1fr)_minmax(0,3fr)] grid-rows-[minmax(0,1fr)] gap-3 max-[743px]:grid-cols-[minmax(0,1fr)] max-[743px]:grid-rows-[auto_minmax(0,1fr)] in-data-[ui-region=tool-panel]:grid-cols-[minmax(0,1fr)] in-data-[ui-region=tool-panel]:grid-rows-[auto_minmax(0,1fr)]"
    >
      <div
        data-slot="diff-file-select"
        ref={selectRef}
        className={cn("gap-2", IN_TOOL_PANEL_SELECT)}
      >
        <NativeSelect
          aria-label={labels.files}
          className="truncate"
          onChange={(event) => choose(Number(event.currentTarget.value))}
          value={String(index)}
        >
          {listed.map((entry, position) => (
            <NativeSelectOption key={position} value={String(position)}>
              {optionLabel(entry, formatCount)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {moreFiles("select")}
      </div>
      <nav
        aria-label={labels.files}
        data-slot="diff-file-list"
        ref={listRef}
        className={cn(
          "block min-h-0 min-w-0 overflow-auto",
          IN_TOOL_PANEL_FILES,
        )}
      >
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {listed.map((entry, position) => (
            <li key={position}>
              <Button
                aria-current={position === index ? "true" : undefined}
                data-position={position}
                onClick={() => choose(position)}
                variant="ghost"
                className="h-auto min-h-9 w-full flex-col items-start gap-1 px-2 py-2 text-start font-normal whitespace-normal [overflow-wrap:anywhere] aria-[current=true]:bg-accent aria-[current=true]:text-accent-foreground pointer-coarse:min-h-11"
              >
                <span
                  data-slot="diff-path"
                  dir="ltr"
                  className="font-mono text-sm"
                >
                  {markedNodes(entry.path)}
                </span>
                {entry.status && <Status>{entry.status}</Status>}
                <Counts file={entry} format={formatCount} />
              </Button>
            </li>
          ))}
        </ul>
        {moreFiles("list")}
      </nav>
      <span role="status" className="sr-only">{announced}</span>
      <div
        aria-label={markInvisible(file.path)}
        data-slot="diff-file"
        key={index}
        onScroll={(event) =>
          onPositionChange?.({
            file: index,
            scroll: event.currentTarget.scrollTop,
          })}
        ref={(node) => {
          if (node !== null && restoreScroll.current > 0) {
            node.scrollTop = restoreScroll.current;
            restoreScroll.current = 0;
          }
        }}
        role="group"
        tabIndex={0}
        className="flex min-h-0 min-w-0 flex-col overflow-auto rounded-md border border-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <div className="flex flex-wrap items-baseline gap-2 border-b border-border px-3 py-2 text-sm">
          <span
            data-slot="diff-path"
            dir="ltr"
            className="font-mono font-medium"
          >
            {markedNodes(file.path)}
          </span>
          {file.status && <Status>{file.status}</Status>}
          <Counts file={file} format={formatCount} />
        </div>
        {file.notice && (
          <p
            data-slot="diff-status"
            className="m-0 px-3 py-2 text-xs text-muted-foreground"
          >
            {file.notice}
          </p>
        )}
        {file.lines.length > 0 && (
          <PagedLines labels={labels} lines={file.lines} />
        )}
      </div>
    </div>
  );
}
