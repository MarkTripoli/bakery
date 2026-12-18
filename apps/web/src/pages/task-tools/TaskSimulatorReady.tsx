import { useEffect, useId, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import {
  ArrowLeftIcon,
  CircleIcon,
  KeyboardIcon,
  SmartphoneIcon,
  SquareIcon,
} from "lucide-react";
import {
  DeviceScreen,
  HandoffForm,
  PreviewFrame,
  StatusDot,
} from "./tool-parts.tsx";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { PreviewStartResponse } from "../../api/client.ts";
import { useCoarsePointer } from "../../app/responsive.ts";
import { useFrameGrant } from "./use-preview-grant.ts";
import {
  type SimulatorRunFailure,
  simulatorEditsOf,
  simulatorKeystrokeOf,
} from "./task-simulator-state.ts";
import {
  RunFailureNotice,
  useSimulatorMessage,
} from "./TaskSimulatorViews.tsx";
import { useLiveFrames } from "./use-live-frames.ts";
import {
  type SimulatorInputSender,
  useSimulatorInput,
} from "./use-simulator-input.ts";

export function SimulatorReady(
  { taskId, start, stopping, failure, onStop }: Readonly<{
    taskId: string;
    start: PreviewStartResponse;
    stopping: boolean;
    failure: { kind: SimulatorRunFailure; action: "start" | "stop" } | null;
    onStop: () => void;
  }>,
) {
  const message = useSimulatorMessage();
  const frameName = `simulator-${useId().replaceAll(":", "")}`;
  const previewId = start.previewId ?? "";
  const [attempt, setAttempt] = useState(0);
  const [exchanged, setExchanged] = useState(false);
  const [focused, setFocused] = useState(false);
  const grant = useFrameGrant(previewId, attempt);
  const grantId = grant.kind === "ready" ? grant.grant.grantId : null;
  const armed = useRef(false);
  useEffect(() => {
    armed.current = grantId !== null;
    setExchanged(false);
  }, [grantId]);
  const device = start.device ?? message("ready.deviceFallback");
  const frames = useLiveFrames(
    grant.kind === "ready" && exchanged ? grant.grant.previewUrl : null,
    !stopping,
  );
  const input = useSimulatorInput(taskId);
  const unanswered = grant.kind === "failed" || frames.stalled;
  const connecting = !unanswered && frames.shownAt === null;
  const inputOn = !stopping && !unanswered && !connecting;
  const retry = () => {
    setExchanged(false);
    setAttempt(attempt + 1);
    frames.restart();
  };
  return (
    <div
      className="flex min-h-0 flex-auto flex-col gap-2"
      data-ui-region="tool-simulator-ready"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SmartphoneIcon aria-hidden="true" className="size-4" />
          <span className="text-sm font-medium">{device}</span>
        </div>
        <Button variant="ghost" disabled={stopping} onClick={onStop}>
          {message(stopping ? "stopping" : "stop")}
        </Button>
      </div>
      <StatusDot
        tone={stopping || connecting
          ? "neutral"
          : unanswered
          ? "warning"
          : "success"}
        size="small"
        role="status"
      >
        {stopping
          ? message("ready.stopping")
          : connecting
          ? message("ready.connecting")
          : unanswered
          ? message("ready.notAnswering")
          : message("ready.live")}
      </StatusDot>
      <RunFailureNotice failure={failure} action="stop" />
      <DeviceScreen
        fit="container"
        alt={message("ready.frame", { device })}
        src={frames.src}
        loading={frames.shownAt === null}
        state={stopping || unanswered ? "dimmed" : "default"}
        onLoad={frames.onLoad}
        onError={frames.onError}
        onTap={inputOn ? input.tap : undefined}
        tabIndex={inputOn ? 0 : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={inputOn ? (event) => forwardKey(event, input) : undefined}
        onPaste={inputOn ? (event) => forwardPaste(event, input) : undefined}
      />
      <DeviceControls input={input} enabled={inputOn} />
      <span className="sr-only" aria-hidden="true">
        <PreviewFrame
          name={frameName}
          title={message("ready.exchange")}
          tabIndex={-1}
          onLoad={() => {
            if (armed.current) setExchanged(true);
          }}
        />
      </span>
      {grant.kind === "ready"
        ? (
          <HandoffForm
            key={grant.grant.grantId}
            action={grant.grant.exchangeUrl}
            fields={{ grant: grant.grant.grant }}
            target={frameName}
            autoSubmit
          />
        )
        : null}
      <div
        className="flex h-28 flex-none flex-col gap-2 overflow-y-auto"
        data-ui-region="tool-simulator-message"
      >
        {unanswered && !stopping
          ? (
            <Alert className="py-2 border-warning/40 text-warning" role="alert">
              <AlertDescription>{message("ready.stalled")}</AlertDescription>
              <AlertAction>
                <Button size="sm" variant="ghost" onClick={retry}>
                  {message("tryAgain")}
                </Button>
              </AlertAction>
            </Alert>
          )
          : input.failed && !stopping
          ? (
            <Alert className="py-2" role="alert" variant="destructive">
              <AlertDescription>
                {message("ready.inputFailed")}
              </AlertDescription>
            </Alert>
          )
          : <ScreenHint enabled={inputOn} focused={focused} />}
      </div>
    </div>
  );
}

function forwardKey(
  event: KeyboardEvent<HTMLElement>,
  input: SimulatorInputSender,
) {
  if (event.target !== event.currentTarget) return;
  const stroke = simulatorKeystrokeOf(event);
  switch (stroke.kind) {
    case "leave":
      if (event.key === "Escape") event.stopPropagation();
      event.currentTarget.blur();
      return;
    case "ignore":
      return;
    case "key":
      event.preventDefault();
      input.press(stroke.key);
      return;
    case "text":
      event.preventDefault();
      input.type(stroke.text);
      return;
  }
}

function forwardPaste(
  event: ClipboardEvent<HTMLElement>,
  input: SimulatorInputSender,
) {
  event.preventDefault();
  input.paste(event.clipboardData.getData("text"));
}

function ScreenHint(
  { enabled, focused }: Readonly<{ enabled: boolean; focused: boolean }>,
) {
  const message = useSimulatorMessage();
  const coarse = useCoarsePointer();
  if (!enabled || coarse) return null;
  return (
    <p className="text-sm text-foreground/70" aria-live="polite">
      {message(focused ? "ready.hintFocused" : "ready.hint")}
    </p>
  );
}

function DeviceControls(
  { input, enabled }: Readonly<{
    input: SimulatorInputSender;
    enabled: boolean;
  }>,
) {
  const message = useSimulatorMessage();
  const coarse = useCoarsePointer();
  const [typing, setTyping] = useState(false);
  const buttons = [
    { Glyph: ArrowLeftIcon, label: "ready.back", key: "back" },
    { Glyph: CircleIcon, label: "ready.home", key: "home" },
    { Glyph: SquareIcon, label: "ready.recent", key: "overview" },
  ] as const;
  return (
    <div className="flex flex-col gap-2">
      <TooltipProvider>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {buttons.map((button) => (
            <Tooltip key={button.key}>
              <TooltipTrigger asChild>
                <Button
                  aria-label={message(button.label)}
                  size="icon-sm"
                  variant="ghost"
                  disabled={!enabled}
                  onClick={() => input.press(button.key)}
                >
                  <button.Glyph aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{message(button.label)}</TooltipContent>
            </Tooltip>
          ))}
          {coarse
            ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={message("ready.keyboard")}
                    size="icon-sm"
                    variant="ghost"
                    disabled={!enabled}
                    aria-pressed={typing}
                    onClick={() => setTyping(!typing)}
                  >
                    <KeyboardIcon aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{message("ready.keyboard")}</TooltipContent>
              </Tooltip>
            )
            : null}
        </div>
      </TooltipProvider>
      {coarse && typing && enabled ? <TypeField input={input} /> : null}
    </div>
  );
}

function TypeField({ input }: Readonly<{ input: SimulatorInputSender }>) {
  const message = useSimulatorMessage();
  const id = useId();
  const [draft, setDraft] = useState("");
  const change = (next: string) => {
    for (const edit of simulatorEditsOf(draft, next)) {
      if (edit.kind === "key") input.press(edit.key);
      else input.type(edit.text);
    }
    setDraft(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{message("ready.typeField")}</Label>
      <Input
        autoComplete="off"
        id={id}
        name="simulator-text"
        onChange={(event) => change(event.target.value)}
        type="text"
        onKeyDown={(event) => {
          if (event.key === "Enter") input.press("enter");
        }}
        value={draft}
      />
    </div>
  );
}
