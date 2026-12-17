import { createElement } from "react";
import type {
  RunIdentityProps,
  RunOutputPanelProps,
  RunOutputState,
} from "../pages/task-run-stream-view.tsx";
import type { ArtifactPaneProps } from "../pages/task-artifact-pane-view.tsx";

export const runOutputFixtureStates = [
  "default",
  "truncated",
  "reconnecting",
  "reset",
  "exit",
  "interrupted",
  "quota",
  "usage-unknown",
  "timeout",
  "lost-lease",
] as const;

export type RunOutputFixtureState = (typeof runOutputFixtureStates)[number];
type Notice = Readonly<{
  title: string;
  description: string;
  actionLabel: string;
}>;
type FixtureState = Readonly<{
  notice: Notice | undefined;
  lease: string;
  outputState: RunOutputState;
}>;

const stateData: Record<RunOutputFixtureState, FixtureState> = {
  default: {
    notice: undefined,
    lease: "Machine is working on it",
    outputState: "live",
  },
  truncated: {
    lease: "Machine is working on it",
    outputState: "truncated",
    notice: {
      title: "Output truncated",
      description:
        "Showing the latest 64 KiB. Earlier output remains in the durable archive.",
      actionLabel: "Download full output",
    },
  },
  reconnecting: {
    lease: "Machine is working on it",
    outputState: "reconnecting",
    notice: {
      title: "Reconnecting",
      description:
        "Showing the last saved state. Live updates will continue when you are reconnected.",
      actionLabel: "Retry connection",
    },
  },
  reset: {
    lease: "Machine is working on it",
    outputState: "reset",
    notice: {
      title: "History expired",
      description:
        "The live cursor is no longer retained. Load the durable archive to recover earlier output.",
      actionLabel: "Load archive",
    },
  },
  exit: {
    lease: "Machine is no longer working on it",
    outputState: "complete",
    notice: {
      title: "Process exited · code 0",
      description:
        "Execution finished. Review and merge are separate decisions.",
      actionLabel: "Open artifacts",
    },
  },
  interrupted: {
    lease: "Machine is working on it",
    outputState: "interrupted",
    notice: {
      title: "Output interrupted",
      description:
        "The stream ended before a terminal record. Execution outcome is unknown.",
      actionLabel: "Reload run",
    },
  },
  quota: {
    lease: "Machine is working on it",
    outputState: "interrupted",
    notice: {
      title: "Run paused · storage capacity",
      description:
        "Free space or increase capacity before another artifact can publish.",
      actionLabel: "Manage storage",
    },
  },
  "usage-unknown": {
    lease: "Machine is working on it",
    outputState: "interrupted",
    notice: {
      title: "Usage unavailable",
      description:
        "The provider has not reported final usage. No estimated charge is shown.",
      actionLabel: "Refresh usage",
    },
  },
  timeout: {
    lease: "Machine is no longer working on it",
    outputState: "interrupted",
    notice: {
      title: "Run timed out",
      description:
        "The worker exceeded its execution deadline. The output saved so far is kept.",
      actionLabel: "View run details",
    },
  },
  "lost-lease": {
    lease: "Machine stopped responding. Bakery took the task back.",
    outputState: "interrupted",
    notice: {
      title: "Task taken back",
      description:
        "The machine stopped responding and the task was taken back. The last output is kept; live status is not confirmed.",
      actionLabel: "Reload run",
    },
  },
};

const output = [
  "14:32:01  worker atlas-01 acquired attempt 2",
  "14:32:02  $ pnpm test:unit",
  "14:32:03  artifact retention … passed",
  "14:32:04  immutable revision … passed",
  "14:32:05  18 tests passed, 0 failed",
  "14:32:06  writing delivery-notes.md",
  "14:32:07  published revision 3",
] as const;

export type RunRevisionSummary = Readonly<{
  title: string;
  baseRevision: string;
  candidateRevision: string;
  summary: string;
  disclaimer: string;
  diffLink: Readonly<{ href: string; label: string }>;
}>;

export type RunArtifactSummary = Readonly<{
  title: string;
  name: string;
  revision: string;
  size: string;
  detail: string;
}>;

export type RunOutputFixtureData = Readonly<{
  title: string;
  description: string;
  reference: string;
  status: string;
  notice: Notice | undefined;
  identity: RunIdentityProps;
  output: RunOutputPanelProps;
  revision: RunRevisionSummary;
  artifact: RunArtifactSummary;
  inspector: Omit<ArtifactPaneProps, "onVersionChange">;
}>;

export function runOutputFixtureData(state: string): RunOutputFixtureData {
  const selected = runOutputFixtureStates.find((value) => value === state) ??
    "default";
  const fixture = stateData[selected];
  return {
    title: "Make artifact delivery durable",
    description: "Platform / bakery · started 2 minutes ago",
    reference: "TASK 130 · RUN 42",
    status: fixture.notice?.title ?? "Running",
    notice: fixture.notice,
    identity: {
      title: "Where this ran",
      worker: "atlas-01",
      attempt: "Try 2",
      lease: fixture.lease,
      // A lease that was taken back is a warning, like the page.
      leaseTone: selected === "lost-lease" ? "warning" : undefined,
      detail: "Ran on atlas-01",
      unknownLabel: "Unknown",
    },
    output: {
      title: "Run output",
      state: fixture.outputState,
      entries: [
        ...output,
        selected === "exit"
          ? "14:32:08  process exited (0)"
          : "14:32:08  waiting for next output…",
      ].map((message, index) => ({ id: String(index), message })),
      statusLabel: selected === "default" ? "Live" : "Last saved output",
      captureLabel: "stdout + stderr · cursor 128",
      downloadLink: { href: "#output", label: "Download output" },
      latestLabel: "Jump to latest",
    },
    revision: {
      title: "Changes",
      baseRevision: "8ac02e1",
      candidateRevision: "5d138ac",
      summary: "3 files · +84 −12",
      disclaimer:
        "Observed repository state. No review or merge decision recorded.",
      diffLink: { href: "#diff", label: "View diff" },
    },
    artifact: {
      title: "Artifacts",
      name: "delivery-notes.md",
      revision: "Version 3",
      size: "12.8 KiB",
      detail: "A saved version never changes.",
    },
    inspector: {
      label: "Artifact",
      title: "delivery-notes.md",
      meta: "Version 3 · text/plain",
      versions: [{ value: "revision-3", label: "Version 3" }],
      version: "revision-3",
      state: "ready",
      labels: {
        paneTitle: "Artifact",
        versionSelect: "Artifact version",
        preview: "Preview",
        truncated: "Preview truncated",
        unavailable: "Preview unavailable",
        loading: "Loading artifact",
        empty: "No artifact",
        error: "Could not load artifact",
        forbidden: "Artifact unavailable",
        offline: "Offline",
        reconnecting: "Reconnecting",
        download: "Download",
        open: "Open",
        details: "Details",
      },
      details: createElement(
        "dl",
        {
          className:
            "grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm [overflow-wrap:anywhere]",
        },
        createElement(
          "div",
          { className: "contents" },
          createElement("dt", { className: "text-muted-foreground" }, "ID"),
          createElement("dd", null, "00000000-0000-4000-8000-000000000102"),
        ),
        createElement(
          "div",
          { className: "contents" },
          createElement(
            "dt",
            { className: "text-muted-foreground" },
            "Version",
          ),
          createElement("dd", null, "3"),
        ),
        createElement(
          "div",
          { className: "contents" },
          createElement("dt", { className: "text-muted-foreground" }, "Digest"),
          createElement("dd", null, "a".repeat(64)),
        ),
        createElement(
          "div",
          { className: "contents" },
          createElement("dt", { className: "text-muted-foreground" }, "Size"),
          createElement("dd", null, "97 bytes"),
        ),
        createElement(
          "div",
          { className: "contents" },
          createElement(
            "dt",
            { className: "text-muted-foreground" },
            "Media type",
          ),
          createElement("dd", null, "text/plain"),
        ),
        createElement(
          "div",
          { className: "contents" },
          createElement(
            "dt",
            { className: "text-muted-foreground" },
            "Provenance",
          ),
          createElement("dd", null, "00000000-0000-4000-8000-000000000104"),
        ),
      ),
      preview: createElement(
        "pre",
        { dir: "ltr" },
        "# Delivery notes\n\nArtifact retention and immutable revisions verified.\n18 tests passed, 0 failed.",
      ),
      openHref:
        "/tasks/00000000-0000-4000-8000-000000000101/artifacts/00000000-0000-4000-8000-000000000102",
    },
  };
}
