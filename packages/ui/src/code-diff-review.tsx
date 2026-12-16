import { memo, useEffect, useRef, useState } from "react";
import { Button } from "./atoms/Button.tsx";
import { Text } from "./atoms/Text.tsx";
import { VisuallyHidden } from "./atoms/VisuallyHidden.tsx";
import {
  DIFF_SIGNS,
  diffFileOptionLabel,
  type DiffPosition,
  type DiffReviewFile,
  type DiffReviewLabels,
  type DiffReviewLine,
  markInvisible,
  splitIndent,
} from "./code-diff.ts";
import { markedNodes } from "./invisible-marks.ts";
import { VersionPicker } from "./molecules/VersionPicker.tsx";

export type { DiffPosition, DiffReviewFile, DiffReviewLabels };

type CountFormat = (value: number) => string;

const LINE_PAGE = 2000;
const FILE_PAGE = 100;

function Counts(
  { file, format }: {
    readonly file: DiffReviewFile;
    readonly format: CountFormat;
  },
) {
  if (file.countsNote !== undefined) {
    return <span className="ui-diff-review__status">{file.countsNote}</span>;
  }
  return file.counts === undefined
    ? null
    : (
      <span className="ui-diff-review__counts" dir="ltr">
        <span data-change="added">
          {DIFF_SIGNS.added}
          {format(file.counts.added)}
        </span>
        <span data-change="removed">
          {DIFF_SIGNS.removed}
          {format(file.counts.removed)}
        </span>
      </span>
    );
}

type LinesProps = {
  readonly lines: readonly DiffReviewLine[];
  readonly labels: DiffReviewLabels;
};

const Lines = memo(function Lines(
  { lines, shown, labels }: LinesProps & { readonly shown: number },
) {
  return (
    <table className="ui-diff-review__lines" dir="ltr">
      <thead>
        <tr>
          <th scope="col">{labels.oldLine}</th>
          <th scope="col">{labels.newLine}</th>
          <th scope="col">{labels.change}</th>
        </tr>
      </thead>
      <tbody>
        {lines.slice(0, shown).map((line, index) => (
          <tr data-change={line.kind} key={index}>
            {line.kind === "hunk" || line.kind === "note"
              ? <td colSpan={3}>{markedNodes(line.text)}</td>
              : (
                <>
                  <td className="ui-diff-review__number">{line.oldNumber}</td>
                  <td className="ui-diff-review__number">{line.newNumber}</td>
                  <td>
                    <span className="ui-diff-review__line">
                      <span aria-hidden="true" className="ui-diff-review__sign">
                        {DIFF_SIGNS[line.kind]}
                      </span>
                      {line.kind === "context"
                        ? null
                        : <VisuallyHidden>{labels[line.kind]}</VisuallyHidden>}
                      <code>{indented(line.text)}</code>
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
  const [indent, rest] = splitIndent(text);
  return (
    <>
      {indent !== "" && <span className="ui-diff-review__indent">{indent}
      </span>}
      {markedNodes(rest)}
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
          onClick={(event) => {
            if (shown + LINE_PAGE >= lines.length) {
              event.currentTarget.closest<HTMLElement>("[tabindex]")?.focus({
                preventScroll: true,
              });
            }
            setShown(shown + LINE_PAGE);
          }}
          variant="secondary"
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
      <div className="ui-diff-review__more">
        <Text variant="muted">
          {labels.filesShown(
            formatCount(listed.length),
            formatCount(files.length),
          )}
        </Text>
        <Button onClick={() => revealMore(container)} variant="quiet">
          {labels.moreFiles}
        </Button>
      </div>
    );
  return (
    <div className="ui-diff-review">
      <div className="ui-diff-review__select" ref={selectRef}>
        <VersionPicker
          label={labels.files}
          labelHidden
          onChange={(value) => choose(Number(value))}
          value={String(index)}
          versions={listed.map((entry, position) => ({
            id: String(position),
            label: diffFileOptionLabel(entry, formatCount),
          }))}
        />
        {moreFiles("select")}
      </div>
      <nav
        aria-label={labels.files}
        className="ui-diff-review__files"
        ref={listRef}
      >
        <ul>
          {listed.map((entry, position) => (
            <li key={position}>
              <button
                aria-current={position === index ? "true" : undefined}
                data-position={position}
                onClick={() => choose(position)}
                type="button"
              >
                <span className="ui-diff-review__path" dir="ltr">
                  {markedNodes(entry.path)}
                </span>
                {entry.status && (
                  <span className="ui-diff-review__status">{entry.status}</span>
                )}
                <Counts file={entry} format={formatCount} />
              </button>
            </li>
          ))}
        </ul>
        {moreFiles("list")}
      </nav>
      <VisuallyHidden role="status">{announced}</VisuallyHidden>
      <div
        aria-label={markInvisible(file.path)}
        className="ui-diff-review__file"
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
      >
        <div className="ui-diff-review__heading">
          <span className="ui-diff-review__path" dir="ltr">
            {markedNodes(file.path)}
          </span>
          {file.status && (
            <span className="ui-diff-review__status">{file.status}</span>
          )}
          <Counts file={file} format={formatCount} />
        </div>
        {file.notice && <p className="ui-diff-review__status">{file.notice}</p>}
        {file.lines.length > 0 && (
          <PagedLines labels={labels} lines={file.lines} />
        )}
      </div>
    </div>
  );
}
