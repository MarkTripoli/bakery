import { useEffect, useId, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import * as UI from "@bakery/ui";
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
    <UI.Stack gap="compact" data-ui-region="tool-simulator-ready">
      <UI.Inline gap="compact" variant="trailing">
        <UI.Inline gap="compact">
          <UI.IconGlyph name="phone" />
          <UI.Text variant="strong">{device}</UI.Text>
        </UI.Inline>
        <UI.Button variant="quiet" disabled={stopping} onClick={onStop}>
          {message(stopping ? "stopping" : "stop")}
        </UI.Button>
      </UI.Inline>
      <UI.StatusDot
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
      </UI.StatusDot>
      <RunFailureNotice failure={failure} action="stop" />
      <UI.DeviceScreen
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
      <UI.VisuallyHidden aria-hidden="true">
        <UI.PreviewFrame
          name={frameName}
          title={message("ready.exchange")}
          tabIndex={-1}
          onLoad={() => {
            if (armed.current) setExchanged(true);
          }}
        />
      </UI.VisuallyHidden>
      {grant.kind === "ready"
        ? (
          <UI.HandoffForm
            key={grant.grant.grantId}
            action={grant.grant.exchangeUrl}
            fields={{ grant: grant.grant.grant }}
            target={frameName}
            autoSubmit
          />
        )
        : null}
      <UI.Stack gap="compact" data-ui-region="tool-simulator-message">
        {unanswered && !stopping
          ? (
            <UI.InlineNotice
              role="alert"
              tone="warning"
              action={
                <UI.Button variant="quiet" onClick={retry}>
                  {message("tryAgain")}
                </UI.Button>
              }
            >
              {message("ready.stalled")}
            </UI.InlineNotice>
          )
          : input.failed && !stopping
          ? (
            <UI.InlineNotice role="alert" tone="error">
              {message("ready.inputFailed")}
            </UI.InlineNotice>
          )
          : <ScreenHint enabled={inputOn} focused={focused} />}
      </UI.Stack>
    </UI.Stack>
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
    <UI.Text variant="hint" aria-live="polite">
      {message(focused ? "ready.hintFocused" : "ready.hint")}
    </UI.Text>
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
    { glyph: "back", label: "ready.back", key: "back" },
    { glyph: "home", label: "ready.home", key: "home" },
    { glyph: "recent-apps", label: "ready.recent", key: "overview" },
  ] as const;
  return (
    <UI.Stack gap="compact">
      <UI.Inline gap="compact" variant="center">
        {buttons.map((button) => (
          <UI.Tooltip key={button.key} content={message(button.label)}>
            <UI.IconButton
              label={message(button.label)}
              variant="compact"
              disabled={!enabled}
              onClick={() =>
                input.press(button.key)}
            >
              <UI.IconGlyph name={button.glyph} />
            </UI.IconButton>
          </UI.Tooltip>
        ))}
        {coarse
          ? (
            <UI.Tooltip content={message("ready.keyboard")}>
              <UI.IconButton
                label={message("ready.keyboard")}
                variant="compact"
                disabled={!enabled}
                aria-pressed={typing}
                onClick={() => setTyping(!typing)}
              >
                <UI.IconGlyph name="keyboard" />
              </UI.IconButton>
            </UI.Tooltip>
          )
          : null}
      </UI.Inline>
      {coarse && typing && enabled ? <TypeField input={input} /> : null}
    </UI.Stack>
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
    <UI.Field label={message("ready.typeField")} htmlFor={id}>
      <UI.TextInput
        autoComplete="off"
        id={id}
        name="simulator-text"
        onChange={change}
        type="text"
        onKeyDown={(event) => {
          if (event.key === "Enter") input.press("enter");
        }}
        value={draft}
      />
    </UI.Field>
  );
}
