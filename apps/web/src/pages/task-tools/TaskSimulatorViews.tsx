import { useState } from "react";
import * as UI from "@bakery/ui";
import type { PreviewStartResponse } from "../../api/client.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { lastLines } from "./task-preview-state.ts";
import {
  type SimulatorRunFailure,
  type SimulatorSetupReason,
  type SimulatorStepMark,
  simulatorFailureReasonOf,
  simulatorStepMarks,
  type SimulatorUnavailable,
} from "./task-simulator-state.ts";

const LOG_LINES_SHOWN = 8;

export function useSimulatorMessage() {
  const { translate } = useI18n();
  return (key: string, values?: Record<string, string | number>) =>
    translate(`tasks.simulator.${key}` as never, values as never);
}

export function useMachineName(machine: string | null): string {
  const message = useSimulatorMessage();
  return machine ?? message("machine.fallback");
}

export function SimulatorLoading() {
  const message = useSimulatorMessage();
  return (
    <UI.Stack
      gap="compact"
      aria-busy="true"
      role="status"
      aria-label={message("loading")}
      data-ui-region="tool-simulator-loading"
    >
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
    </UI.Stack>
  );
}

export function SimulatorLoadFailed(
  { onRetry }: Readonly<{ onRetry: () => void }>,
) {
  const message = useSimulatorMessage();
  const { translate } = useI18n();
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      role="alert"
      data-ui-region="tool-simulator-error"
      icon={<UI.IconGlyph name="circle-alert" size="large" />}
      title={message("loadFailed.title")}
      description={message("loadFailed.body")}
      action={
        <UI.Button variant="primary" onClick={onRetry}>
          {translate("tasks.tools.retry")}
        </UI.Button>
      }
    />
  );
}

export function RunFailureNotice(
  { failure, action }: Readonly<{
    failure: { kind: SimulatorRunFailure; action: "start" | "stop" } | null;
    action: "start" | "stop";
  }>,
) {
  const message = useSimulatorMessage();
  if (failure === null || failure.action !== action) return null;
  const key = failure.kind === "failed"
    ? `failure.${action}`
    : `failure.${failure.kind}`;
  return (
    <UI.InlineNotice
      role="alert"
      tone="error"
      data-ui-region="tool-simulator-run-failure"
    >
      {message(key)}
    </UI.InlineNotice>
  );
}

function HowToToggle(
  { label, open, onToggle }: Readonly<{
    label: string;
    open: boolean;
    onToggle: () => void;
  }>,
) {
  return (
    <UI.Button variant="secondary" aria-expanded={open} onClick={onToggle}>
      {label}
    </UI.Button>
  );
}

function HowToList({ machine }: Readonly<{ machine: string }>) {
  const message = useSimulatorMessage();
  return (
    <UI.Stack gap="compact" data-ui-region="tool-simulator-howto">
      <UI.Text variant="caption">
        {message("howto.title", { machine })}
      </UI.Text>
      <UI.Stack
        gap="compact"
        role="list"
        aria-label={message("howto.title", { machine })}
      >
        {(["kvm", "sdk", "avd"] as const).map((item) => (
          <UI.StatusDot key={item} tone="neutral" size="small" role="listitem">
            {message(`howto.${item}`)}
          </UI.StatusDot>
        ))}
      </UI.Stack>
    </UI.Stack>
  );
}

export function HowTo(
  { label, machine }: Readonly<{ label: string; machine: string }>,
) {
  const [open, setOpen] = useState(false);
  return (
    <UI.Stack gap="standard">
      <UI.Inline gap="compact">
        <HowToToggle
          label={label}
          open={open}
          onToggle={() => setOpen(!open)}
        />
      </UI.Inline>
      {open ? <HowToList machine={machine} /> : null}
    </UI.Stack>
  );
}

export function SimulatorEmpty(
  { machine, started, failure, pending, onStart }: Readonly<{
    machine: string | null;
    started: boolean;
    failure: { kind: SimulatorRunFailure; action: "start" | "stop" } | null;
    pending: boolean;
    onStart: () => void;
  }>,
) {
  const message = useSimulatorMessage();
  const name = useMachineName(machine);
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region={started
        ? "tool-simulator-stopped"
        : "tool-simulator-empty"}
      icon={<UI.IconGlyph name="phone" size="large" />}
      title={message(started ? "stopped.title" : "empty.title")}
      description={message(started ? "stopped.body" : "empty.body", {
        machine: name,
      })}
      action={
        <UI.Stack gap="standard">
          <RunFailureNotice failure={failure} action="start" />
          <UI.Inline gap="compact">
            <UI.Button
              variant="primary"
              state={pending ? "loading" : "default"}
              onClick={onStart}
            >
              <UI.IconGlyph name="phone" />
              {message("start")}
            </UI.Button>
          </UI.Inline>
          {started ? null : (
            <UI.Text variant="caption">
              {message("empty.mac", { machine: name })}
            </UI.Text>
          )}
        </UI.Stack>
      }
    />
  );
}

export function SimulatorUnavailableView(
  { reason }: Readonly<{ reason: SimulatorUnavailable }>,
) {
  const message = useSimulatorMessage();
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region="tool-simulator-unavailable"
      icon={<UI.IconGlyph name="phone" size="large" />}
      title={message("empty.title")}
      description={message(`unavailable.${reason}`)}
    />
  );
}

export function SimulatorNeedsSetup(
  { machine, reason }: Readonly<{
    machine: string | null;
    reason: SimulatorSetupReason;
  }>,
) {
  const message = useSimulatorMessage();
  const name = useMachineName(machine);
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region="tool-simulator-needs-setup"
      icon={<UI.IconGlyph name="phone" size="large" />}
      title={message("needsSetup.title", { machine: name })}
      description={message(`needsSetup.${reason}`)}
      action={<HowTo label={message("howto.setup")} machine={name} />}
    />
  );
}

export function SimulatorOtherTask(
  { machine, busyTaskId }: Readonly<{
    machine: string | null;
    busyTaskId: string | null;
  }>,
) {
  const message = useSimulatorMessage();
  const name = useMachineName(machine);
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region="tool-simulator-other-task"
      icon={<UI.IconGlyph name="phone" size="large" />}
      title={message("empty.title")}
      description={message("empty.body", { machine: name })}
      action={
        <UI.Stack gap="standard">
          <UI.Inline gap="compact">
            <UI.Button variant="primary" disabled>
              <UI.IconGlyph name="phone" />
              {message("start")}
            </UI.Button>
          </UI.Inline>
          <UI.Text variant="caption" role="status">
            {message("otherTask.body", { machine: name })}
          </UI.Text>
          {busyTaskId === null ? null : (
            <RouterLink
              params={{ taskId: busyTaskId }}
              to="/tasks/$taskId"
              variant="sentence"
            >
              {message("otherTask.open")}
            </RouterLink>
          )}
        </UI.Stack>
      }
    />
  );
}

export function SimulatorOffline(
  { machine }: Readonly<{ machine: string | null }>,
) {
  const message = useSimulatorMessage();
  const name = useMachineName(machine);
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region="tool-simulator-offline"
      icon={<UI.IconGlyph name="phone" size="large" />}
      title={message("empty.title")}
      description={message("empty.body", { machine: name })}
      action={
        <UI.Stack gap="standard">
          <UI.Inline gap="compact">
            <UI.Button variant="primary" disabled>
              <UI.IconGlyph name="phone" />
              {message("start")}
            </UI.Button>
          </UI.Inline>
          <UI.Text variant="caption" role="status">
            {message("offline.body", { machine: name })}
          </UI.Text>
        </UI.Stack>
      }
    />
  );
}

function StepMark({ mark }: Readonly<{ mark: SimulatorStepMark }>) {
  switch (mark) {
    case "done":
      return <UI.IconGlyph name="circle-check" size="small" />;
    case "running":
      return <UI.Spinner />;
    case "pending":
      return <UI.IconGlyph name="circle-dashed" size="small" />;
    case "skipped":
      return (
        <UI.Icon size="small">
          <path d="M6 12h12" />
        </UI.Icon>
      );
  }
}

function StartSteps(
  { start }: Readonly<{ start: PreviewStartResponse }>,
) {
  const message = useSimulatorMessage();
  const marks = simulatorStepMarks(start.step);
  const device = start.device;
  const rows = [
    {
      name: "boot",
      mark: marks.boot,
      label: device === null
        ? message("step.bootDefault")
        : message("step.boot", { device }),
    },
    {
      name: "install",
      mark: marks.install,
      label: message(
        marks.install === "skipped" ? "step.installSkipped" : "step.install",
      ),
    },
    { name: "open", mark: marks.open, label: message("step.open") },
  ] as const;
  return (
    <UI.Stack
      gap="compact"
      role="list"
      aria-label={message("starting.steps")}
      data-ui-region="tool-simulator-steps"
    >
      {rows.map((row) => (
        <UI.Inline
          key={row.name}
          gap="compact"
          role="listitem"
          data-step={row.name}
          data-step-state={row.mark}
        >
          <StepMark mark={row.mark} />
          <UI.Text
            variant={row.mark === "done" || row.mark === "running"
              ? "body"
              : "muted"}
          >
            {row.label}
            <UI.VisuallyHidden>
              {message(`step.state.${row.mark}`)}
            </UI.VisuallyHidden>
          </UI.Text>
        </UI.Inline>
      ))}
    </UI.Stack>
  );
}

export function SimulatorStarting(
  { start, stopping, onStop }: Readonly<{
    start: PreviewStartResponse;
    stopping: boolean;
    onStop: () => void;
  }>,
) {
  const message = useSimulatorMessage();
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      data-ui-region="tool-simulator-starting"
      role="status"
      aria-busy="true"
      icon={<UI.Spinner />}
      title={start.device === null
        ? message("starting.titleDefault")
        : message("starting.title", { device: start.device })}
      description={message("starting.on", { machine: start.machineName })}
      action={
        <UI.Stack gap="standard">
          <StartSteps start={start} />
          <UI.Text variant="caption">{message("starting.hint")}</UI.Text>
          <UI.Button
            variant="quiet"
            state={stopping ? "loading" : "default"}
            onClick={onStop}
          >
            {message("stop")}
          </UI.Button>
        </UI.Stack>
      }
    />
  );
}

export function SimulatorFailed(
  { start, failure, pending, onTryAgain }: Readonly<{
    start: PreviewStartResponse;
    failure: { kind: SimulatorRunFailure; action: "start" | "stop" } | null;
    pending: boolean;
    onTryAgain: () => void;
  }>,
) {
  const message = useSimulatorMessage();
  const reason = simulatorFailureReasonOf(start.failureCode);
  const machine = start.machineName;
  const missingPiece = reason === "kvm_missing" ||
    reason === "emulator_missing" || reason === "adb_missing" ||
    reason === "avd_missing";
  const body = reason === "other"
    ? start.failureDetail ?? message("failed.generic", { machine })
    : message(`failed.reason.${reason}`, { machine });
  const log = lastLines(start.logTail, LOG_LINES_SHOWN);
  const [howToOpen, setHowToOpen] = useState(false);
  return (
    <UI.EmptyState
      layout="centered"
      titleStyle="heading"
      role="alert"
      data-ui-region="tool-simulator-failed"
      icon={<UI.IconGlyph name="circle-alert" size="large" />}
      title={message("failed.title")}
      description={body}
      action={
        <UI.Stack gap="standard">
          {log.trim() === ""
            ? null
            : <UI.CodeBlock code={log} aria-label={message("failed.log")} />}
          <RunFailureNotice failure={failure} action="start" />
          <UI.Inline gap="compact">
            {missingPiece
              ? (
                <HowToToggle
                  label={message("howto.install")}
                  open={howToOpen}
                  onToggle={() => setHowToOpen(!howToOpen)}
                />
              )
              : null}
            <UI.Button
              variant="primary"
              state={pending ? "loading" : "default"}
              onClick={onTryAgain}
            >
              <UI.IconGlyph name="refresh" />
              {message("tryAgain")}
            </UI.Button>
          </UI.Inline>
          {missingPiece && howToOpen ? <HowToList machine={machine} /> : null}
        </UI.Stack>
      }
    />
  );
}
