import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { markedNodes } from "@/components/ui/code/invisible-marks";

export type CodeBlockProps = Omit<HTMLAttributes<HTMLElement>, "children"> & {
  code: string;
  copied?: boolean;
  language?: string;
  state?: "default" | "copied" | "overflowing" | "long-content";
  variant?: "plain" | "syntax" | "command";
};

const DIFF_LINE_TONE: Record<string, string> = {
  "+": "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  "-": "bg-destructive/10 text-destructive",
  "@": "text-muted-foreground",
};

function diffLines(code: string): ReactNode {
  return code.split("\n").map((line, index) => (
    <span
      className={cn("block", DIFF_LINE_TONE[line.charAt(0)])}
      data-diff-line={line.charAt(0) || " "}
      key={index}
    >
      {line}
      {"\n"}
    </span>
  ));
}

export function CodeBlock(
  {
    className,
    code,
    copied = false,
    language,
    state = copied ? "copied" : "default",
    variant = "plain",
    ...props
  }: CodeBlockProps,
) {
  const text = code.replace(/\r\n?/g, "\n");
  return (
    <pre
      className={cn(
        "overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre",
        variant === "command" &&
          "bg-zinc-950 whitespace-pre-wrap text-zinc-50 [overflow-wrap:anywhere] dark:bg-zinc-900",
        state === "long-content" && "max-h-96 overflow-y-auto",
        className,
      )}
      {...props}
      tabIndex={props.tabIndex ?? (state === "overflowing" ? 0 : undefined)}
      data-slot="code-block"
      data-state={state}
      data-variant={variant}
    ><code data-language={language}>{language === "diff" ? diffLines(text) : markedNodes(text)}</code>{copied
      ? <span aria-live="polite" className="sr-only">Copied</span>
      : null}</pre>
  );
}

export type SetupKeyProps = HTMLAttributes<HTMLDivElement> & {
  children: string;
  variant?: "default" | "pairing";
};

export function SetupKey(
  { children, className, variant = "default", ...props }: SetupKeyProps,
) {
  return (
    <div
      className={cn(
        "rounded-md border bg-muted px-3 py-2 font-mono text-sm tracking-wider break-all select-all",
        variant === "pairing" && "text-center text-lg tracking-[0.2em]",
        className,
      )}
      {...props}
      data-slot="setup-key"
      data-state="default"
      data-variant={variant}
    >
      {children}
    </div>
  );
}
