import { DIFF_SIGNS, type DiffFile } from "@/lib/code-diff";
import { cn } from "@/lib/utils";
import { diffFiles } from "@/lib/code-patch";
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
          <span className="block [&+&]:mt-3" key={fileIndex}>
            {file.path === ""
              ? null
              : (
                <span className="mb-1 flex flex-wrap items-baseline gap-2">
                  <span className="[overflow-wrap:anywhere]">
                    {markedNodes(file.path)}
                  </span>
                  <span className="text-success" data-change="added">
                    +{file.added}
                  </span>
                  <span className="text-destructive" data-change="removed">
                    {DIFF_SIGNS.removed}
                    {file.removed}
                  </span>
                </span>
              )}
            {file.lines.map((line, index) => (
              <span
                className={cn(
                  "relative grid grid-cols-[auto_1fr] gap-x-2 whitespace-pre-wrap [overflow-wrap:anywhere]",
                  line.kind === "added" && "bg-success/15",
                  line.kind === "removed" && "bg-destructive/15",
                  (line.kind === "hunk" || line.kind === "note") &&
                    "opacity-70",
                )}
                data-change={line.kind}
                key={index}
              >
                <span
                  className={cn(
                    line.kind === "added" && "text-success",
                    line.kind === "removed" && "text-destructive",
                  )}
                >
                  {line.sign}
                </span>
                <span>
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
