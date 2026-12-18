import { lazy, Suspense } from "react";
import type { MessageActionsProps } from "./message-actions-clean.tsx";
import type { ThinkingLoaderProps } from "./thinking-loader-clean.tsx";
import type { ToolCallCardProps } from "./tool-call-card-clean.tsx";

export type { ToolCallStatus } from "./tool-call-card-clean.tsx";

const LoadedToolCallCard = lazy(() =>
  import("./tool-call-card-clean.tsx").then((module) => ({
    default: module.ToolCallCard,
  }))
);

const LoadedMessageActions = lazy(() =>
  import("./message-actions-clean.tsx").then((module) => ({
    default: module.MessageActions,
  }))
);

const LoadedThinkingLoader = lazy(() =>
  import("./thinking-loader-clean.tsx").then((module) => ({
    default: module.ThinkingLoader,
  }))
);

function ToolCallCardPlaceholder(
  { name, summary, statusLabel, className }: ToolCallCardProps,
) {
  return (
    <div className={className} data-slot="tool-call-card-loading">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium wrap-anywhere">{name}</span>
        {summary
          ? <span className="text-muted-foreground">{summary}</span>
          : null}
        {statusLabel
          ? <span className="ms-auto text-muted-foreground">{statusLabel}</span>
          : null}
      </div>
    </div>
  );
}

export function ToolCallCard(props: ToolCallCardProps) {
  return (
    <Suspense fallback={<ToolCallCardPlaceholder {...props} />}>
      <LoadedToolCallCard {...props} />
    </Suspense>
  );
}

export function MessageActions(props: MessageActionsProps) {
  return (
    <Suspense fallback={null}>
      <LoadedMessageActions {...props} />
    </Suspense>
  );
}

export function ThinkingLoader(props: ThinkingLoaderProps) {
  return (
    <Suspense
      fallback={<span className={props.className}>{props.phases?.[0]}</span>}
    >
      <LoadedThinkingLoader {...props} />
    </Suspense>
  );
}
