import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import {
  onlineManager,
  type QueryClient,
  useQueryClient,
  useQueryErrorResetBoundary,
} from "@tanstack/react-query";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  browserOnLine,
  type StatusKind,
  statusOfError,
} from "./status-page-kind.ts";
import { preloadOfflineScenes } from "./status-scene-preload.ts";

const MAINTENANCE_RETRY_MS = 15_000;
const RECONNECTING_RETRY_MS = 5_000;
const COPIED_MS = 2_500;

function useWorkPath(): string {
  const router = useRouter();
  return Object.hasOwn(router.routesByPath, "/tasks") ? "/tasks" : "/";
}

function GoToWork() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const workPath = useWorkPath();
  return (
    <UI.Button onClick={() => void navigate({ to: workPath })} type="button">
      {translate("shell.states.statusGoToWork")}
    </UI.Button>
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
      <UI.DataText data-testid="status-request-id" variant="code">
        {requestId}
      </UI.DataText>
      <UI.Button
        onClick={() => void copy()}
        type="button"
        variant="secondary"
      >
        {translate(
          copied ? "shell.states.statusCopied" : "shell.states.statusCopy",
        )}
      </UI.Button>
      <UI.VisuallyHidden as="div" role="status">
        {copied ? translate("shell.states.statusCopied") : ""}
      </UI.VisuallyHidden>
    </>
  );
}

export function NotFoundStatus() {
  const { translate } = useI18n();
  return (
    <UI.StatusPage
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
    <UI.StatusPage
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
    <UI.StatusPage
      action={action}
      data-testid="status-offline"
      description={translate("shell.states.statusOfflineDescription")}
      scene="offline"
      title={translate("shell.states.statusOfflineTitle")}
    />
  );
}

function usePausedWithoutData(): boolean {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  return useSyncExternalStore(
    (notify) => cache.subscribe(notify),
    () =>
      cache.findAll({
        predicate: (query) =>
          query.state.fetchStatus === "paused" &&
          query.state.data === undefined,
      }).length > 0,
  );
}

const PAGE_STILL_LOADING = [
  '[data-ui-component="skeleton"]',
  '[data-state="loading"]:not(button)',
  '[role="status"][aria-busy="true"]',
].join();

function hasFirstLoad(client: QueryClient): boolean {
  return client.getQueryCache().findAll({
    predicate: (query) =>
      query.state.data === undefined &&
      query.state.errorUpdateCount === 0 &&
      query.state.fetchStatus !== "idle",
  }).length > 0;
}

function useReplacedByOfflinePage(page: RefObject<HTMLElement | null>) {
  const client = useQueryClient();
  const router = useRouter();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const waitingForConnection = usePausedWithoutData();
  const [keptPath, setKeptPath] = useState<string | null>(null);
  const [replacedPath, setReplacedPath] = useState<string | null>(null);
  useEffect(() =>
    onlineManager.subscribe((online) => {
      if (online) {
        setReplacedPath(null);
        return;
      }
      const stillLoading = hasFirstLoad(client) &&
        page.current?.querySelector(PAGE_STILL_LOADING) != null;
      setKeptPath(stillLoading ? null : router.state.location.pathname);
    }), [client, page, router]);
  const offline = !onlineManager.isOnline();
  const replaced = (offline && replacedPath === pathname) ||
    (waitingForConnection && keptPath !== pathname);
  if (offline && replaced && replacedPath !== pathname) {
    setReplacedPath(pathname);
  }
  return replaced;
}

export function OfflineGate(
  { children, page }: {
    readonly children: ReactNode;
    readonly page: RefObject<HTMLElement | null>;
  },
) {
  const { translate } = useI18n();
  const router = useRouter();
  const replaced = useReplacedByOfflinePage(page);
  useEffect(() => {
    preloadOfflineScenes();
  }, []);
  if (!replaced) return <>{children}</>;
  return (
    <OfflineStatus
      action={
        <UI.Button onClick={() => void router.invalidate()} type="button">
          {translate("core.actions.retry")}
        </UI.Button>
      }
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
    <UI.Button onClick={retry} type="button">
      {translate(
        kind === "reconnecting"
          ? "shell.states.statusTryNow"
          : "core.actions.retry",
      )}
    </UI.Button>
  );
  if (kind === "offline") return <OfflineStatus action={tryAgain} />;
  if (kind === "reconnecting") {
    return (
      <UI.StatusPage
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
      <UI.StatusPage
        action={tryAgain}
        data-testid="status-maintenance"
        description={translate("shell.states.statusMaintenanceDescription")}
        scene="maintenance"
        title={translate("shell.states.statusMaintenanceTitle")}
      />
    );
  }
  return (
    <UI.StatusPage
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
