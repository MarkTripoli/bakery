import { useState } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  Loader2Icon,
  MinusIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { CodeBlock, StatusDot } from "./tool-parts.tsx";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import type { PreviewStartResponse } from "../../api/client.ts";
import { PanelLink, SENTENCE_LINK_CLASS } from "./PanelLink.tsx";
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
    <div
      aria-busy="true"
      role="status"
      aria-label={message("loading")}
      data-ui-region="tool-simulator-loading"
      className="flex flex-col gap-2"
    >
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
    </div>
  );
}

export function SimulatorLoadFailed(
  { onRetry }: Readonly<{ onRetry: () => void }>,
) {
  const message = useSimulatorMessage();
  const { translate } = useI18n();
  return (
    <Empty
      role="alert"
      data-ui-region="tool-simulator-error"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlertIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("loadFailed.title")}</EmptyTitle>
        <EmptyDescription>{message("loadFailed.body")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="default" onClick={onRetry}>
          {translate("tasks.tools.retry")}
        </Button>
      </EmptyContent>
    </Empty>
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
    <Alert
      role="alert"
      variant="destructive"
      data-ui-region="tool-simulator-run-failure"
    >
      <AlertDescription>{message(key)}</AlertDescription>
    </Alert>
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
    <Button variant="outline" aria-expanded={open} onClick={onToggle}>
      {label}
    </Button>
  );
}

function HowToList({ machine }: Readonly<{ machine: string }>) {
  const message = useSimulatorMessage();
  return (
    <div
      className="flex flex-col gap-2 justify-self-center text-start"
      data-ui-region="tool-simulator-howto"
    >
      <p className="text-sm text-foreground/70">
        {message("howto.title", { machine })}
      </p>
      <div
        className="flex flex-col gap-2"
        role="list"
        aria-label={message("howto.title", { machine })}
      >
        {(["kvm", "sdk", "avd"] as const).map((item) => (
          <StatusDot key={item} tone="neutral" size="small" role="listitem">
            {message(`howto.${item}`)}
          </StatusDot>
        ))}
      </div>
    </div>
  );
}

export function HowTo(
  { label, machine }: Readonly<{ label: string; machine: string }>,
) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <HowToToggle
          label={label}
          open={open}
          onToggle={() => setOpen(!open)}
        />
      </div>
      {open ? <HowToList machine={machine} /> : null}
    </div>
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
    <Empty
      data-ui-region={started
        ? "tool-simulator-stopped"
        : "tool-simulator-empty"}
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SmartphoneIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          {message(started ? "stopped.title" : "empty.title")}
        </EmptyTitle>
        <EmptyDescription>
          {message(started ? "stopped.body" : "empty.body", {
            machine: name,
          })}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <RunFailureNotice failure={failure} action="start" />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="default"
              disabled={pending}
              aria-busy={pending || undefined}
              onClick={onStart}
            >
              {pending
                ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                )
                : <SmartphoneIcon aria-hidden="true" />}
              {message("start")}
            </Button>
          </div>
          {started ? null : (
            <p className="text-sm text-foreground/70">
              {message("empty.mac", { machine: name })}
            </p>
          )}
        </div>
      </EmptyContent>
    </Empty>
  );
}

export function SimulatorUnavailableView(
  { reason }: Readonly<{ reason: SimulatorUnavailable }>,
) {
  const message = useSimulatorMessage();
  return (
    <Empty data-ui-region="tool-simulator-unavailable">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SmartphoneIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("empty.title")}</EmptyTitle>
        <EmptyDescription>{message(`unavailable.${reason}`)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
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
    <Empty data-ui-region="tool-simulator-needs-setup">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SmartphoneIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          {message("needsSetup.title", { machine: name })}
        </EmptyTitle>
        <EmptyDescription>{message(`needsSetup.${reason}`)}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <HowTo label={message("howto.setup")} machine={name} />
      </EmptyContent>
    </Empty>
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
    <Empty data-ui-region="tool-simulator-other-task">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SmartphoneIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("empty.title")}</EmptyTitle>
        <EmptyDescription>
          {message("empty.body", { machine: name })}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="default" disabled>
              <SmartphoneIcon aria-hidden="true" />
              {message("start")}
            </Button>
          </div>
          <p className="text-sm text-foreground/70" role="status">
            {message("otherTask.body", { machine: name })}
          </p>
          {busyTaskId === null ? null : (
            <PanelLink
              item={{ kind: "task", id: busyTaskId }}
              href={`/tasks/${busyTaskId}`}
              className={SENTENCE_LINK_CLASS}
            >
              {message("otherTask.open")}
            </PanelLink>
          )}
        </div>
      </EmptyContent>
    </Empty>
  );
}

export function SimulatorOffline(
  { machine }: Readonly<{ machine: string | null }>,
) {
  const message = useSimulatorMessage();
  const name = useMachineName(machine);
  return (
    <Empty data-ui-region="tool-simulator-offline">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SmartphoneIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("empty.title")}</EmptyTitle>
        <EmptyDescription>
          {message("empty.body", { machine: name })}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="default" disabled>
              <SmartphoneIcon aria-hidden="true" />
              {message("start")}
            </Button>
          </div>
          <p className="text-sm text-foreground/70" role="status">
            {message("offline.body", { machine: name })}
          </p>
        </div>
      </EmptyContent>
    </Empty>
  );
}

function StepMark({ mark }: Readonly<{ mark: SimulatorStepMark }>) {
  switch (mark) {
    case "done":
      return <CircleCheckIcon aria-hidden="true" className="size-4" />;
    case "running":
      return (
        <Loader2Icon
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
      );
    case "pending":
      return <CircleDashedIcon aria-hidden="true" className="size-4" />;
    case "skipped":
      return <MinusIcon aria-hidden="true" className="size-4" />;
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
    <div
      className="flex flex-col gap-2"
      role="list"
      aria-label={message("starting.steps")}
      data-ui-region="tool-simulator-steps"
    >
      {rows.map((row) => (
        <div
          key={row.name}
          className="flex flex-wrap items-center gap-2"
          role="listitem"
          data-step={row.name}
          data-step-state={row.mark}
        >
          <StepMark mark={row.mark} />
          <span
            className={row.mark === "done" || row.mark === "running"
              ? "text-sm"
              : "text-sm text-foreground/70"}
          >
            {row.label}
            <span className="sr-only">
              {message(`step.state.${row.mark}`)}
            </span>
          </span>
        </div>
      ))}
    </div>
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
    <Empty
      data-ui-region="tool-simulator-starting"
      role="status"
      aria-busy="true"
    >
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Loader2Icon
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none"
          />
        </EmptyMedia>
        <EmptyTitle>
          {start.device === null
            ? message("starting.titleDefault")
            : message("starting.title", { device: start.device })}
        </EmptyTitle>
        <EmptyDescription>
          {message("starting.on", { machine: start.machineName })}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <StartSteps start={start} />
          <p className="text-sm text-foreground/70">
            {message("starting.hint")}
          </p>
          <Button
            variant="ghost"
            disabled={stopping}
            aria-busy={stopping || undefined}
            onClick={onStop}
          >
            {stopping
              ? (
                <Loader2Icon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )
              : null}
            {message("stop")}
          </Button>
        </div>
      </EmptyContent>
    </Empty>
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
    <Empty role="alert" data-ui-region="tool-simulator-failed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleAlertIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("failed.title")}</EmptyTitle>
        <EmptyDescription>{body}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          {log.trim() === ""
            ? null
            : <CodeBlock code={log} aria-label={message("failed.log")} />}
          <RunFailureNotice failure={failure} action="start" />
          <div className="flex flex-wrap items-center gap-2">
            {missingPiece
              ? (
                <HowToToggle
                  label={message("howto.install")}
                  open={howToOpen}
                  onToggle={() => setHowToOpen(!howToOpen)}
                />
              )
              : null}
            <Button
              variant="default"
              disabled={pending}
              aria-busy={pending || undefined}
              onClick={onTryAgain}
            >
              {pending
                ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                )
                : <RefreshCwIcon aria-hidden="true" />}
              {message("tryAgain")}
            </Button>
          </div>
          {missingPiece && howToOpen ? <HowToList machine={machine} /> : null}
        </div>
      </EmptyContent>
    </Empty>
  );
}
