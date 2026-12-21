import { useId, useState } from "react";
import { BrainIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export const REASONING_PREVIEW_LINES = 6;

export type ReasoningBlockProps = Readonly<{
  text: string;
  durationMs?: number | null;
  live?: boolean;
}>;

function latestLine(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.at(-1) ?? "";
}

export function reasoningSeconds(durationMs: number | null | undefined) {
  return Math.max(1, Math.round((durationMs ?? 0) / 1000));
}

export function ReasoningBlock(
  { durationMs, live = false, text }: ReasoningBlockProps,
) {
  const { translate: t } = useI18n();
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState(false);
  const bodyId = useId();
  const long = text.split("\n").length > REASONING_PREVIEW_LINES ||
    text.length > REASONING_PREVIEW_LINES * 90;
  const clamped = long && !whole;
  const label = live
    ? t("tasks.conversation.reasoning.live", { line: latestLine(text) })
    : t("tasks.conversation.reasoning.done", {
      seconds: reasoningSeconds(durationMs),
    });
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-ui-component="reasoningBlock"
      data-state={open ? "open" : "closed"}
      data-live={live || undefined}
      className="flex flex-col gap-1.5"
    >
      <CollapsibleTrigger
        aria-controls={bodyId}
        className="group/reasoning inline-flex min-h-8 max-w-full items-center gap-1.5 self-start rounded-md px-1 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
      >
        <BrainIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className={cn("min-w-0 truncate", live && "animate-pulse")}>
          {label}
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]/reasoning:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        id={bodyId}
        className="ml-2 flex flex-col gap-1 border-l border-border/70 pl-3"
      >
        <div
          data-slot="reasoning-text"
          data-clamped={clamped || undefined}
          className={cn(
            "text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground wrap-anywhere",
            clamped &&
              "line-clamp-6 [mask-image:linear-gradient(to_bottom,black_60%,transparent)]",
          )}
        >
          {text}
        </div>
        {long
          ? (
            <Button
              variant="link"
              size="xs"
              className="self-start px-0 text-muted-foreground pointer-coarse:h-11"
              aria-expanded={whole}
              aria-controls={bodyId}
              onClick={() => setWhole((value) => !value)}
            >
              {whole
                ? t("tasks.conversation.reasoning.showLess")
                : t("tasks.conversation.reasoning.showAll")}
            </Button>
          )
          : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
