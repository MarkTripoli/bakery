import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { StatusPage } from "@/components/shell/status-page";
import { DataText } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  browserOnLine,
  type StatusKind,
  statusOfError,
} from "./status-page-kind.ts";

const MAINTENANCE_RETRY_MS = 15_000;
const RECONNECTING_RETRY_MS = 5_000;
const COPIED_MS = 2_500;

export function useWorkPath(): string {
  const router = useRouter();
  return Object.hasOwn(router.routesByPath, "/tasks") ? "/tasks" : "/";
}

function GoToWork() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const workPath = useWorkPath();
  return (
    <Button
      className="pointer-coarse:h-11"
      onClick={() => void navigate({ to: workPath })}
      type="button"
    >
      {translate("shell.states.statusGoToWork")}
    </Button>
  );
}

function RequestId({ requestId }: { readonly requestId: string }) {
  const { translate } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = globalThis.setTimeout(() => setCopied(false), COPIED_MS);
    return () => globalThis.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(requestId);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <span>{translate("shell.states.statusRequestId")}</span>
      <DataText data-testid="status-request-id">{requestId}</DataText>
      <Button
        className="pointer-coarse:h-11"
        onClick={() => void copy()}
        type="button"
        variant="outline"
      >
        {translate(
          copied ? "shell.states.statusCopied" : "shell.states.statusCopy",
        )}
      </Button>
      <div className="sr-only" role="status">
        {copied ? translate("shell.states.statusCopied") : ""}
      </div>
    </>
  );
}

export function NotFoundStatus() {
  const { translate } = useI18n();
  return (
    <StatusPage
      action={<GoToWork />}
      data-testid="status-not-found"
      description={translate("shell.states.statusNotFoundDescription")}
      scene="not-found"
      title={translate("shell.states.statusNotFoundTitle")}
    />
  );
}

export function ForbiddenStatus() {
  const { translate } = useI18n();
  return (
    <StatusPage
      action={<GoToWork />}
      data-testid="forbidden-state"
      description={translate("shell.states.statusForbiddenDescription")}
      scene="forbidden"
      title={translate("shell.states.statusForbiddenTitle")}
    />
  );
}

function useAutoRetry(kind: StatusKind, retry: () => void) {
  useEffect(() => {
    if (kind === "offline") {
      globalThis.addEventListener("online", retry);
      return () => globalThis.removeEventListener("online", retry);
    }
    if (kind === "maintenance" || kind === "reconnecting") {
      const timer = globalThis.setInterval(
        retry,
        kind === "maintenance" ? MAINTENANCE_RETRY_MS : RECONNECTING_RETRY_MS,
      );
      return () => globalThis.clearInterval(timer);
    }
  }, [kind, retry]);
}

function OfflineStatus({ action }: { readonly action: ReactNode }) {
  const { translate } = useI18n();
  return (
    <StatusPage
      action={action}
      data-testid="status-offline"
      description={translate("shell.states.statusOfflineDescription")}
      scene="offline"
      title={translate("shell.states.statusOfflineTitle")}
    />
  );
}

export function ErrorStatus({ error, reset }: ErrorComponentProps) {
  const { translate } = useI18n();
  const router = useRouter();
  const queryReset = useQueryErrorResetBoundary();
  const onLine = browserOnLine();
  const { kind, requestId } = statusOfError(error, onLine);
  const retry = useCallback(() => {
    queryReset.reset();
    reset();
    void router.invalidate();
  }, [queryReset, reset, router]);
  useAutoRetry(kind, retry);
  if (kind === "forbidden") return <ForbiddenStatus />;
  const tryAgain = (
    <Button className="pointer-coarse:h-11" onClick={retry} type="button">
      {translate(
        kind === "reconnecting"
          ? "shell.states.statusTryNow"
          : "core.actions.retry",
      )}
    </Button>
  );
  if (kind === "offline") return <OfflineStatus action={tryAgain} />;
  if (kind === "reconnecting") {
    return (
      <StatusPage
        action={tryAgain}
        data-testid="status-reconnecting"
        description={translate("shell.states.statusReconnectingDescription")}
        scene="reconnecting"
        title={translate("shell.states.statusReconnectingTitle")}
      />
    );
  }
  if (kind === "maintenance") {
    return (
      <StatusPage
        action={tryAgain}
        data-testid="status-maintenance"
        description={translate("shell.states.statusMaintenanceDescription")}
        scene="maintenance"
        title={translate("shell.states.statusMaintenanceTitle")}
      />
    );
  }
  return (
    <StatusPage
      action={tryAgain}
      data-testid="status-server-error"
      description={translate("shell.states.statusServerErrorDescription")}
      detail={requestId === null
        ? undefined
        : <RequestId requestId={requestId} />}
      scene="server-error"
      title={translate("shell.states.statusServerErrorTitle")}
    />
  );
}
