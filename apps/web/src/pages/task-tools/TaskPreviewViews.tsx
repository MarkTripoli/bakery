import { useEffect, useId, useState } from "react";
import { Loader2Icon, MonitorIcon, RefreshCwIcon } from "lucide-react";
import { LoadFailedState } from "@/components/load-failed";
import {
  CodeBlock,
  DataText,
  HandoffForm,
  PreviewFrame,
  StatusDot,
} from "./tool-parts.tsx";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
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
    <div
      aria-busy="true"
      role="status"
      aria-label={message("loading")}
      data-ui-region="tool-preview-loading"
      className="flex flex-col gap-2"
    >
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
      <Skeleton className="motion-reduce:animate-none h-5 w-full" />
    </div>
  );
}

export function PreviewLoadFailed(
  { onRetry }: Readonly<{ onRetry: () => void }>,
) {
  const message = useMessage();
  const { translate } = useI18n();
  return (
    <LoadFailedState
      data-ui-region="tool-preview-error"
      title={message("loadFailed.title")}
      description={message("loadFailed.body")}
      action={
        <Button variant="outline" onClick={onRetry}>
          {translate("tasks.tools.retry")}
        </Button>
      }
    />
  );
}

export function PreviewNoRepository() {
  const message = useMessage();
  return (
    <Empty data-ui-region="tool-preview-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("noRepository.title")}</EmptyTitle>
        <EmptyDescription>{message("noRepository.body")}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function StartFailureNotice(
  { failure, machine }: Readonly<
    { failure: PreviewStartFailure | null; machine: string | null }
  >,
) {
  const message = useMessage();
  return failure === null ? null : (
    <Alert
      role="alert"
      variant="destructive"
      data-ui-region="tool-preview-start-failure"
    >
      <AlertDescription>
        {failure === "machineOffline" && machine !== null
          ? message("failure.machineOfflineNamed", { machine })
          : message(`failure.${failure}`)}
      </AlertDescription>
    </Alert>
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
    <Empty data-ui-region="tool-preview-empty">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("idle.title")}</EmptyTitle>
        <EmptyDescription>{message("idle.body")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <div className="flex flex-col gap-2">
            <CodeBlock code={command} variant="command" />
            <p className="text-sm text-foreground/70">
              {message("idle.source", { repository })}
            </p>
          </div>
          <p className="text-sm text-foreground/70">{message("idle.limit")}</p>
          <StartFailureNotice failure={failure} machine={machine} />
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
                : null}
              {message("start")}
            </Button>
            {admin
              ? (
                <Button variant="outline" onClick={onChange}>
                  {message("change")}
                </Button>
              )
              : null}
          </div>
          {admin ? null : (
            <p className="text-sm text-foreground/70">
              {message("askAdminChange")}
            </p>
          )}
        </div>
      </EmptyContent>
    </Empty>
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
    <Empty data-ui-region="tool-preview-no-command">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorIcon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{message("noCommand.title", { repository })}</EmptyTitle>
        <EmptyDescription>
          {message(NO_COMMAND_BODY[defaultRead])}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {admin
          ? (
            <Button variant="default" onClick={onSet}>
              {message("set")}
            </Button>
          )
          : (
            <p className="text-sm text-foreground/70">
              {message("askAdminSet")}
            </p>
          )}
      </EmptyContent>
    </Empty>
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
    : <CodeBlock code={shown} aria-label={label} />;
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
    <Empty
      data-ui-region="tool-preview-starting"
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
          {message("starting.title", {
            command: start.command,
            machine: start.machineName,
          })}
        </EmptyTitle>
        <EmptyDescription>{message("starting.body")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full flex-col gap-4">
          <Log
            text={start.logTail}
            label={message("starting.log")}
            lines={LOG_LINES_SHOWN}
          />
          <StartFailureNotice failure={failure} machine={null} />
          <Button
            variant="outline"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={onStop}
          >
            {pending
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
    <LoadFailedState
      data-ui-region="tool-preview-offline"
      title={message("offline", { machine })}
      description={message(
        pressed && !pending ? "offline.checkedAgain" : "offline.next",
      )}
      action={
        <div className="flex flex-col gap-4">
          <StartFailureNotice
            failure={failure === "machineOffline" ? null : failure}
            machine={machine}
          />
          <Button
            variant="default"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={() => {
              setPressed(true);
              onStartAgain();
            }}
          >
            {pending
              ? (
                <Loader2Icon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )
              : null}
            {message("startAgain")}
          </Button>
        </div>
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
    <LoadFailedState
      data-ui-region={`tool-preview-${kind}`}
      title={title}
      description={body}
      action={
        <div className="flex flex-col gap-4">
          {kind === "portNotFound" && !full ? null : (
            <Log
              text={start.logTail}
              label={message("log")}
              lines={logLines}
            />
          )}
          {kind === "exited"
            ? (
              <p className="text-sm text-foreground/70">
                {message("exited.next")}
              </p>
            )
            : null}
          <StartFailureNotice failure={failure} machine={start.machineName} />
          <div className="flex flex-wrap items-center gap-2">
            {admin && kind === "portNotFound"
              ? (
                <Button variant="default" onClick={onSetPort}>
                  {message("setPort")}
                </Button>
              )
              : null}
            <Button
              variant={admin && kind === "portNotFound" ? "outline" : "default"}
              disabled={pending}
              aria-busy={pending || undefined}
              onClick={onStartAgain}
            >
              {pending
                ? (
                  <Loader2Icon
                    aria-hidden="true"
                    className="animate-spin motion-reduce:animate-none"
                  />
                )
                : null}
              {message("startAgain")}
            </Button>
            {admin && kind !== "portNotFound"
              ? (
                <Button variant="outline" onClick={onChange}>
                  {message("change")}
                </Button>
              )
              : null}
            {kind === "portNotFound"
              ? (
                <Button
                  variant="outline"
                  aria-expanded={full}
                  onClick={() => setFull(!full)}
                >
                  {message(full ? "hideLog" : "showLog")}
                </Button>
              )
              : null}
          </div>
        </div>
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
    <div className="flex flex-col gap-2" data-ui-region="tool-preview-ready">
      {showsFrame
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-label={message("ready.reload")}
              size="icon-sm"
              variant="ghost"
              onClick={() => setAttempt(attempt + 1)}
            >
              <RefreshCwIcon aria-hidden="true" />
            </Button>
            <DataText
              variant="code"
              fit
              aria-label={message("ready.address")}
            >
              {address}
            </DataText>
            {phone ? null : (
              <ToggleGroup
                aria-label={message("ready.width")}
                type="single"
                variant="outline"
                value={width}
                onValueChange={(value) => {
                  if (value === "") return;
                  setWidth(
                    widths.find((option) =>
                      option === value
                    ) ?? "fit",
                  );
                }}
              >
                {widths.map((option) => (
                  <ToggleGroupItem key={option} value={option}>
                    {message(`ready.width.${option}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </div>
        )
        : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusDot tone="success" size="small" role="status">
          {message("ready.status", {
            command: start.command,
            machine: start.machineName,
            port: start.port ?? "",
          })}
        </StatusDot>
        <div className="flex flex-wrap items-center gap-2">
          {showsFrame
            ? (
              <Button
                variant="ghost"
                onClick={() => void openTab()}
              >
                {message("ready.openTab")}
              </Button>
            )
            : null}
          <Button
            variant="outline"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={onStop}
          >
            {pending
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
      </div>
      <StartFailureNotice failure={failure} machine={null} />
      {frame.kind === "notConfigured" || tabFailed === "notConfigured"
        ? (
          <Alert className="border-warning/40 text-warning" role="alert">
            <AlertDescription>
              {message(
                serverAdmin
                  ? "ready.notConfigured.admin"
                  : "ready.notConfigured.member",
              )}
            </AlertDescription>
          </Alert>
        )
        : frame.kind === "failed" || tabFailed === "failed"
        ? (
          <Alert role="alert" variant="destructive">
            <AlertDescription>{message("ready.grantFailed")}</AlertDescription>
            <AlertAction>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setTabFailed(null);
                  setAttempt(attempt + 1);
                }}
              >
                {message("ready.tryAgain")}
              </Button>
            </AlertAction>
          </Alert>
        )
        : null}
      {frame.kind === "notConfigured" ? null : (
        <PreviewFrame
          name={frameName}
          title={message("ready.frame", { task: title })}
          deviceWidth={PREVIEW_WIDTH_PIXELS[width]}
        />
      )}
      {frame.kind === "ready"
        ? (
          <HandoffForm
            key={frame.grant.grantId}
            action={frame.grant.exchangeUrl}
            fields={{ grant: frame.grant.grant }}
            target={frameName}
            autoSubmit
          />
        )
        : null}
      {tabGrant === null ? null : (
        <HandoffForm
          key={tabGrant.grantId}
          action={tabGrant.exchangeUrl}
          fields={{ grant: tabGrant.grant }}
          target="_blank"
          autoSubmit
        />
      )}
    </div>
  );
}
