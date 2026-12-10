import { useEffect, useId, useState } from "react";
import * as UI from "@bakery/ui";
import type { PreviewStartResponse } from "../../api/client.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { PreviewStartFailure } from "./task-preview-state.ts";
import {
  exitCodeOf,
  lastLines,
  PREVIEW_PORT_WAIT_SECONDS,
  PREVIEW_WIDTH_PIXELS,
  type PreviewWidth,
} from "./task-preview-state.ts";
import {
  type PreviewGrantOutcome,
  useFrameGrant,
  usePreviewGrantRequest,
} from "./use-preview-grant.ts";
import type { PreviewAccessResponse } from "../../api/client.ts";
import type { DefaultRead } from "../projects/preview-command-state.ts";

const LOG_LINES_SHOWN = 8;

const NO_COMMAND_BODY: Readonly<Record<DefaultRead, string>> = {
  read: "noCommand.body",
  unreadable: "noCommand.unreadable",
  unseen: "noCommand.unseen",
};

function useMessage() {
  const { translate } = useI18n();
  return (key: string, values?: Record<string, string | number>) =>
    translate(`tasks.preview.command.${key}` as never, values as never);
}

export function PreviewLoading() {
  const message = useMessage();
  return (
    <UI.Stack
      gap="compact"
      aria-busy="true"
      role="status"
      aria-label={message("loading")}
      data-ui-region="tool-preview-loading"
    >
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
    </UI.Stack>
  );
}

export function PreviewLoadFailed(
  { onRetry }: Readonly<{ onRetry: () => void }>,
) {
  const message = useMessage();
  const { translate } = useI18n();
  return (
    <UI.ErrorState
      data-ui-region="tool-preview-error"
      title={message("loadFailed.title")}
      description={message("loadFailed.body")}
      action={
        <UI.Button variant="secondary" onClick={onRetry}>
          {translate("tasks.tools.retry")}
        </UI.Button>
      }
    />
  );
}

export function PreviewNoRepository() {
  const message = useMessage();
  return (
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-preview-empty"
      icon={<UI.IconGlyph name="monitor" size="large" />}
      title={message("noRepository.title")}
      description={message("noRepository.body")}
    />
  );
}

export function StartFailureNotice(
  { failure, machine }: Readonly<
    { failure: PreviewStartFailure | null; machine: string | null }
  >,
) {
  const message = useMessage();
  return failure === null ? null : (
    <UI.InlineNotice
      role="alert"
      tone="error"
      data-ui-region="tool-preview-start-failure"
    >
      {failure === "machineOffline" && machine !== null
        ? message("failure.machineOfflineNamed", { machine })
        : message(`failure.${failure}`)}
    </UI.InlineNotice>
  );
}

export function PreviewIdle(
  { command, repository, machine, admin, pending, failure, onStart, onChange }:
    Readonly<
      {
        command: string;
        repository: string;
        machine: string | null;
        admin: boolean;
        pending: boolean;
        failure: PreviewStartFailure | null;
        onStart: () => void;
        onChange: () => void;
      }
    >,
) {
  const message = useMessage();
  return (
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-preview-empty"
      icon={<UI.IconGlyph name="monitor" size="large" />}
      title={message("idle.title")}
      description={message("idle.body")}
      action={
        <UI.Stack gap="standard">
          <UI.Stack gap="compact">
            <UI.CodeBlock code={command} variant="command" />
            <UI.Text variant="caption">
              {message("idle.source", { repository })}
            </UI.Text>
          </UI.Stack>
          <UI.Text variant="caption">{message("idle.limit")}</UI.Text>
          <StartFailureNotice failure={failure} machine={machine} />
          <UI.Inline gap="compact" variant="stack">
            <UI.Button
              variant="primary"
              state={pending ? "loading" : "default"}
              onClick={onStart}
            >
              {message("start")}
            </UI.Button>
            {admin
              ? (
                <UI.Button variant="secondary" onClick={onChange}>
                  {message("change")}
                </UI.Button>
              )
              : null}
          </UI.Inline>
          {admin
            ? null
            : <UI.Text variant="caption">{message("askAdminChange")}</UI.Text>}
        </UI.Stack>
      }
    />
  );
}

export function PreviewNoCommand(
  { repository, defaultRead, admin, onSet }: Readonly<{
    repository: string;
    defaultRead: DefaultRead;
    admin: boolean;
    onSet: () => void;
  }>,
) {
  const message = useMessage();
  return (
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-preview-no-command"
      icon={<UI.IconGlyph name="monitor" size="large" />}
      title={message("noCommand.title", { repository })}
      description={message(NO_COMMAND_BODY[defaultRead])}
      action={admin
        ? (
          <UI.Button variant="primary" onClick={onSet}>
            {message("set")}
          </UI.Button>
        )
        : <UI.Text variant="caption">{message("askAdminSet")}</UI.Text>}
    />
  );
}

function Log(
  { text, label, lines }: Readonly<{
    text: string;
    label: string;
    lines: number | null;
  }>,
) {
  const shown = lines === null ? text : lastLines(text, lines);
  return shown.trim() === ""
    ? null
    : <UI.CodeBlock code={shown} aria-label={label} />;
}

export function PreviewStarting(
  { start, pending, failure, onStop }: Readonly<{
    start: PreviewStartResponse;
    pending: boolean;
    failure: PreviewStartFailure | null;
    onStop: () => void;
  }>,
) {
  const message = useMessage();
  return (
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-preview-starting"
      titleStyle="heading"
      role="status"
      aria-busy="true"
      icon={<UI.Spinner />}
      title={message("starting.title", {
        command: start.command,
        machine: start.machineName,
      })}
      description={message("starting.body")}
      action={
        <UI.Stack gap="standard">
          <Log
            text={start.logTail}
            label={message("starting.log")}
            lines={LOG_LINES_SHOWN}
          />
          <StartFailureNotice failure={failure} machine={null} />
          <UI.Button
            variant="secondary"
            state={pending ? "loading" : "default"}
            onClick={onStop}
          >
            {message("stop")}
          </UI.Button>
        </UI.Stack>
      }
    />
  );
}

export function PreviewOffline(
  { machine, pending, failure, onStartAgain }: Readonly<{
    machine: string;
    pending: boolean;
    failure: PreviewStartFailure | null;
    onStartAgain: () => void;
  }>,
) {
  const message = useMessage();
  const [pressed, setPressed] = useState(false);
  return (
    <UI.ErrorState
      data-ui-region="tool-preview-offline"
      title={message("offline", { machine })}
      description={message(
        pressed && !pending ? "offline.checkedAgain" : "offline.next",
      )}
      action={
        <UI.Stack gap="standard">
          <StartFailureNotice
            failure={failure === "machineOffline" ? null : failure}
            machine={machine}
          />
          <UI.Button
            variant="primary"
            state={pending ? "loading" : "default"}
            onClick={() => {
              setPressed(true);
              onStartAgain();
            }}
          >
            {message("startAgain")}
          </UI.Button>
        </UI.Stack>
      }
    />
  );
}

export function PreviewStopped(
  { kind, start, admin, pending, failure, onStartAgain, onChange, onSetPort }:
    Readonly<{
      kind: "portNotFound" | "exited" | "failed";
      start: PreviewStartResponse;
      admin: boolean;
      pending: boolean;
      failure: PreviewStartFailure | null;
      onStartAgain: () => void;
      onChange: () => void;
      onSetPort: () => void;
    }>,
) {
  const message = useMessage();
  const [full, setFull] = useState(false);
  const values = { command: start.command, machine: start.machineName };
  const exitCode = exitCodeOf(start.failureDetail);
  const title = kind === "portNotFound"
    ? message("portNotFound.title", values)
    : kind === "exited"
    ? message("exited.title")
    : message("failed.title");
  const body = kind === "portNotFound"
    ? [
      start.failureDetail,
      message("portNotFound.body", {
        seconds: PREVIEW_PORT_WAIT_SECONDS,
      }),
    ].filter((part) => part !== null && part !== "").join(" ")
    : kind === "exited"
    ? exitCode === null
      ? message("exited.body", values)
      : message("exited.bodyWithCode", { ...values, code: exitCode })
    : start.failureDetail ??
      (start.command.trim() === ""
        ? message("failed.genericNoCommand", values)
        : message("failed.generic", values));
  const logLines = kind === "portNotFound" && full ? null : LOG_LINES_SHOWN;
  return (
    <UI.ErrorState
      data-ui-region={`tool-preview-${kind}`}
      title={title}
      description={body}
      action={
        <UI.Stack gap="standard">
          {kind === "portNotFound" && !full ? null : (
            <Log
              text={start.logTail}
              label={message("log")}
              lines={logLines}
            />
          )}
          {kind === "exited"
            ? <UI.Text variant="caption">{message("exited.next")}</UI.Text>
            : null}
          <StartFailureNotice failure={failure} machine={start.machineName} />
          <UI.Inline gap="compact" variant="stack">
            {admin && kind === "portNotFound"
              ? (
                <UI.Button variant="primary" onClick={onSetPort}>
                  {message("setPort")}
                </UI.Button>
              )
              : null}
            <UI.Button
              variant={admin && kind === "portNotFound"
                ? "secondary"
                : "primary"}
              state={pending ? "loading" : "default"}
              onClick={onStartAgain}
            >
              {message("startAgain")}
            </UI.Button>
            {admin && kind !== "portNotFound"
              ? (
                <UI.Button variant="secondary" onClick={onChange}>
                  {message("change")}
                </UI.Button>
              )
              : null}
            {kind === "portNotFound"
              ? (
                <UI.Button
                  variant="secondary"
                  aria-expanded={full}
                  onClick={() => setFull(!full)}
                >
                  {message(full ? "hideLog" : "showLog")}
                </UI.Button>
              )
              : null}
          </UI.Inline>
        </UI.Stack>
      }
    />
  );
}

export function PreviewReady(
  { start, title, pending, failure, serverAdmin, onStop }: Readonly<{
    start: PreviewStartResponse;
    title: string;
    serverAdmin: boolean;
    pending: boolean;
    failure: PreviewStartFailure | null;
    onStop: () => void;
  }>,
) {
  const message = useMessage();
  const frameName = `preview-${useId().replaceAll(":", "")}`;
  const previewId = start.previewId ?? "";
  const phone = useShellViewport() === "phone";
  const [chosenWidth, setWidth] = useState<PreviewWidth>("fit");
  const width = phone ? "fit" : chosenWidth;
  const [attempt, setAttempt] = useState(0);
  const frame = useFrameGrant(previewId, attempt);
  const requestGrant = usePreviewGrantRequest(previewId);
  const [tabGrant, setTabGrant] = useState<PreviewAccessResponse | null>(null);
  const [tabFailed, setTabFailed] = useState<"notConfigured" | "failed" | null>(
    null,
  );
  useEffect(() => {
    if (tabGrant === null) return;
    const timer = setTimeout(() => setTabGrant(null), 500);
    return () => clearTimeout(timer);
  }, [tabGrant]);
  const openTab = async () => {
    setTabFailed(null);
    const outcome = await requestGrant().catch(
      (): PreviewGrantOutcome => ({ kind: "failed" }),
    );
    if (outcome.kind === "granted") setTabGrant(outcome.grant);
    else setTabFailed(outcome.kind);
  };
  const address = start.port === null ? "" : `localhost:${start.port}`;
  const widths: readonly PreviewWidth[] = ["fit", "laptop", "phone"];
  const showsFrame = frame.kind !== "notConfigured";
  return (
    <UI.Stack gap="compact" data-ui-region="tool-preview-ready">
      {showsFrame
        ? (
          <UI.Inline gap="compact">
            <UI.IconButton
              label={message("ready.reload")}
              variant="compact"
              onClick={() => setAttempt(attempt + 1)}
            >
              <UI.IconGlyph name="refresh" />
            </UI.IconButton>
            <UI.DataText
              variant="code"
              fit
              aria-label={message("ready.address")}
            >
              {address}
            </UI.DataText>
            {phone ? null : (
              <UI.SegmentedControl
                aria-label={message("ready.width")}
                name={`${frameName}-width`}
                value={width}
                onChange={(value) =>
                  setWidth(widths.find((option) => option === value) ?? "fit")}
                options={widths.map((option) => ({
                  value: option,
                  label: message(`ready.width.${option}`),
                }))}
              />
            )}
          </UI.Inline>
        )
        : null}
      <UI.Inline gap="compact" variant="trailing">
        <UI.StatusDot tone="success" size="small" role="status">
          {message("ready.status", {
            command: start.command,
            machine: start.machineName,
            port: start.port ?? "",
          })}
        </UI.StatusDot>
        <UI.Inline gap="compact">
          {showsFrame
            ? (
              <UI.Button variant="quiet" onClick={() => void openTab()}>
                {message("ready.openTab")}
              </UI.Button>
            )
            : null}
          <UI.Button
            variant="secondary"
            state={pending ? "loading" : "default"}
            onClick={onStop}
          >
            {message("stop")}
          </UI.Button>
        </UI.Inline>
      </UI.Inline>
      <StartFailureNotice failure={failure} machine={null} />
      {frame.kind === "notConfigured" || tabFailed === "notConfigured"
        ? (
          <UI.InlineNotice role="alert" tone="warning">
            {message(
              serverAdmin
                ? "ready.notConfigured.admin"
                : "ready.notConfigured.member",
            )}
          </UI.InlineNotice>
        )
        : frame.kind === "failed" || tabFailed === "failed"
        ? (
          <UI.InlineNotice
            role="alert"
            tone="error"
            action={
              <UI.Button
                variant="quiet"
                onClick={() => {
                  setTabFailed(null);
                  setAttempt(attempt + 1);
                }}
              >
                {message("ready.tryAgain")}
              </UI.Button>
            }
          >
            {message("ready.grantFailed")}
          </UI.InlineNotice>
        )
        : null}
      {frame.kind === "notConfigured" ? null : (
        <UI.PreviewFrame
          name={frameName}
          title={message("ready.frame", { task: title })}
          deviceWidth={PREVIEW_WIDTH_PIXELS[width]}
        />
      )}
      {frame.kind === "ready"
        ? (
          <UI.HandoffForm
            key={frame.grant.grantId}
            action={frame.grant.exchangeUrl}
            fields={{ grant: frame.grant.grant }}
            target={frameName}
            autoSubmit
          />
        )
        : null}
      {tabGrant === null ? null : (
        <UI.HandoffForm
          key={tabGrant.grantId}
          action={tabGrant.exchangeUrl}
          fields={{ grant: tabGrant.grant }}
          target="_blank"
          autoSubmit
        />
      )}
    </UI.Stack>
  );
}
