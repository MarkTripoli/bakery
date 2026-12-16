import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CLAMP_LINES = 2;

export function ExpandableFindingText(
  { children, showLabel, hideLabel }: Readonly<{
    children: string;
    showLabel: string;
    hideLabel: string;
  }>,
) {
  const textId = useId();
  const root = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);

  useLayoutEffect(() => {
    const text = root.current?.querySelector<HTMLElement>("p");
    if (!text) return;
    const measure = () => {
      const line = parseFloat(getComputedStyle(text).lineHeight);
      setCut(
        Number.isFinite(line)
          ? text.scrollHeight > CLAMP_LINES * line + 1
          : text.scrollHeight > text.clientHeight + 1,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children, expanded]);

  return (
    <div
      ref={root}
      className="flex flex-col items-start gap-1"
      data-cut={cut ? "true" : undefined}
      data-state={expanded ? "expanded" : "collapsed"}
      data-ui-component="expandableText"
      data-variant="default"
    >
      <p
        id={textId}
        className={cn("text-sm", !expanded && "line-clamp-2")}
      >
        {children}
      </p>
      {cut
        ? (
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            aria-controls={textId}
            aria-expanded={expanded}
            aria-label={expanded ? hideLabel : showLabel}
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? hideLabel : showLabel}
          </Button>
        )
        : null}
    </div>
  );
}
