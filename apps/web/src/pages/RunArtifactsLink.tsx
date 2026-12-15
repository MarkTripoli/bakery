import { useSyncExternalStore } from "react";
import { InlineLink } from "@/components/ui/inline-link";

export const RUN_OUTPUTS_ID = "task-run-artifacts";

const watchPage = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
};

const runOutputs = () => document.getElementById(RUN_OUTPUTS_ID);

const showRunOutputs = () => {
  const target = runOutputs();
  target?.scrollIntoView({ block: "start" });
  target?.focus();
};

export function RunArtifactsLink(
  { label, onLeave }: {
    readonly label: string;
    readonly onLeave?: (() => void) | undefined;
  },
) {
  const onPage = useSyncExternalStore(watchPage, () => runOutputs() !== null);
  if (!onPage) return null;
  return (
    <InlineLink
      href={`#${RUN_OUTPUTS_ID}`}
      onClick={(event) => {
        event.preventDefault();
        if (onLeave === undefined) return showRunOutputs();
        onLeave();
        globalThis.setTimeout(showRunOutputs, 0);
      }}
    >
      {label}
    </InlineLink>
  );
}
