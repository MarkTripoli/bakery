import { memo, useState } from "react";
import { Button } from "./atoms/Button.tsx";
import type { DiffLineKind } from "./code-diff.ts";
import { VersionPicker } from "./molecules/VersionPicker.tsx";

export type DiffReviewLine = {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNumber?: number;
  readonly newNumber?: number;
};

export type DiffReviewFile = {
  readonly path: string;
  readonly counts?: { readonly added: number; readonly removed: number };
  readonly status?: string;
  readonly notice?: string;
  readonly lines: readonly DiffReviewLine[];
};

export type DiffReviewLabels = {
  readonly files: string;
  readonly oldLine: string;
  readonly newLine: string;
  readonly change: string;
  readonly moreLines: string;
};

const LINE_PAGE = 2000;

const SIGNS: Partial<Record<DiffLineKind, string>> = {
  added: "+",
  removed: "-",
  context: "\u00a0",
};

function Counts({ file }: { readonly file: DiffReviewFile }) {
  return file.counts === undefined
    ? null
    : (
      <span className="ui-diff-review__counts" dir="ltr">
        <span data-change="added">+{file.counts.added}</span>
        <span data-change="removed">-{file.counts.removed}</span>
      </span>
    );
}

function optionLabel({ path, counts, status }: DiffReviewFile): string {
  return [
    counts === undefined ? path : `${path} +${counts.added} -${counts.removed}`,
    status,
  ].filter(Boolean).join(" · ");
}

type LinesProps = {
  readonly lines: readonly DiffReviewLine[];
  readonly labels: DiffReviewLabels;
};

const Lines = memo(function Lines(
  { lines, shown, oldLine, newLine, change }:
    & { readonly lines: readonly DiffReviewLine[]; readonly shown: number }
    & Pick<DiffReviewLabels, "oldLine" | "newLine" | "change">,
) {
  return (
    <table className="ui-diff-review__lines" dir="ltr">
      <thead>
        <tr>
          <th scope="col">{oldLine}</th>
          <th scope="col">{newLine}</th>
          <th scope="col">{change}</th>
        </tr>
      </thead>
      <tbody>
        {lines.slice(0, shown).map((line, index) => (
          <tr data-change={line.kind} key={index}>
            {line.kind === "hunk" || line.kind === "note"
              ? <td colSpan={3}>{line.text}</td>
              : (
                <>
                  <td className="ui-diff-review__number">{line.oldNumber}</td>
                  <td className="ui-diff-review__number">{line.newNumber}</td>
                  <td>
                    <span className="ui-diff-review__line">
                      <span className="ui-diff-review__sign">
                        {SIGNS[line.kind]}
                      </span>
                      <code>{line.text}</code>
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

function PagedLines({ lines, labels }: LinesProps) {
  const [shown, setShown] = useState(LINE_PAGE);
  return (
    <>
      <Lines
        change={labels.change}
        lines={lines}
        newLine={labels.newLine}
        oldLine={labels.oldLine}
        shown={shown}
      />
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

export function DiffReview(
  { files, labels }: {
    readonly files: readonly DiffReviewFile[];
    readonly labels: DiffReviewLabels;
  },
) {
  const [chosen, setChosen] = useState(0);
  const index = chosen < files.length ? chosen : 0;
  const file = files[index];
  if (file === undefined) return null;
  return (
    <div className="ui-diff-review">
      <div className="ui-diff-review__select">
        <VersionPicker
          label={labels.files}
          labelHidden
          onChange={(value) => setChosen(Number(value))}
          value={String(index)}
          versions={files.map((entry, position) => ({
            id: String(position),
            label: optionLabel(entry),
          }))}
        />
      </div>
      <nav aria-label={labels.files} className="ui-diff-review__files">
        <ul>
          {files.map((entry, position) => (
            <li key={position}>
              <button
                aria-current={position === index ? "true" : undefined}
                onClick={() => setChosen(position)}
                type="button"
              >
                <span className="ui-diff-review__path" dir="ltr">
                  {entry.path}
                </span>
                {entry.status && (
                  <span className="ui-diff-review__status">{entry.status}</span>
                )}
                <Counts file={entry} />
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div
        aria-label={file.path}
        className="ui-diff-review__file"
        key={index}
        role="group"
        tabIndex={0}
      >
        <div className="ui-diff-review__heading">
          <span className="ui-diff-review__path" dir="ltr">{file.path}</span>
          {file.status && (
            <span className="ui-diff-review__status">{file.status}</span>
          )}
          <Counts file={file} />
        </div>
        {file.notice && <p className="ui-diff-review__status">{file.notice}</p>}
        {file.lines.length > 0 && (
          <PagedLines labels={labels} lines={file.lines} />
        )}
      </div>
    </div>
  );
}
