import { DIFF_SIGNS, type DiffFile } from "./code-diff.ts";
import { diffFiles } from "./code-patch.ts";
import { markedNodes } from "./invisible-marks.ts";
import { useHighlightedCode } from "./use-highlighted-code.ts";

const HIGHLIGHT_LIMIT = 1500;

function extensionOf(path: string): string {
  const file = path.slice(path.lastIndexOf("/") + 1);
  const dot = file.lastIndexOf(".");
  return dot < 0 ? "" : file.slice(dot + 1);
}

export function HighlightedCode(
  { text, language }: { text: string; language: string },
) {
  return <>{useHighlightedCode(text, language)}</>;
}

export function CodeDiff(
  { code, truncated = false }: {
    readonly code: string;
    readonly truncated?: boolean;
  },
) {
  const files = diffFiles(code, truncated);
  const total = files.reduce((sum, file) => sum + file.lines.length, 0);
  return (
    <>
      {files.map((file: DiffFile, fileIndex) => {
        const language = total > HIGHLIGHT_LIMIT ? "" : extensionOf(file.path);
        return (
          <span className="ui-code-diff__file" key={fileIndex}>
            {file.path === "" ? null : (
              <span className="ui-code-diff__path">
                <span className="ui-code-diff__name">
                  {markedNodes(file.path)}
                </span>
                <span className="ui-code-diff__count" data-change="added">
                  +{file.added}
                </span>
                <span className="ui-code-diff__count" data-change="removed">
                  {DIFF_SIGNS.removed}
                  {file.removed}
                </span>
              </span>
            )}
            {file.lines.map((line, index) => (
              <span
                className="ui-code-block__line ui-code-diff__line"
                data-change={line.kind}
                key={index}
              >
                <span className="ui-code-diff__sign">{line.sign}</span>
                <span className="ui-code-diff__text">
                  {line.kind === "added" || line.kind === "removed" ||
                      line.kind === "context"
                    ? <HighlightedCode language={language} text={line.text} />
                    : markedNodes(line.text)}
                </span>
                {"\n"}
              </span>
            ))}
          </span>
        );
      })}
    </>
  );
}
