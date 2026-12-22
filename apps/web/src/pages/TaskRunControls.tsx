import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { RunTimelineEvent } from "@/lib/run-timeline-event";
import { formatDate } from "@bakery/i18n";
import type { RunControl } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { focusAfterPaint } from "../app/focus.ts";
import {
  runControlCapabilitiesQueryOptions,
  runQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InRunDock } from "./task-run-dock/run-dock.tsx";

type Receipt =
  | "idle"
  | "pending"
  | "accepted"
  | "unknown"
  | "conflict"
  | "forbidden"
  | "rejected";
type Intent = { key: string; input: RunControl };
/** What the menu can offer. Resume is the one primary button of a paused run, not a menu item. */
const MENU_ACTIONS = ["pause", "interrupt", "cancel"] as const;
const receiptLabels = {
  pending: "tasks.controls.requestPending",
  accepted: "tasks.controls.accepted",
  unknown: "tasks.controls.unknown",
  conflict: "tasks.controls.requestConflict",
  forbidden: "tasks.controls.requestForbidden",
  rejected: "tasks.controls.rejected",
} as const;
const HEADING_ID = "task-run-heading";
const REFUSED_OUTCOMES: readonly Receipt[] = [
  "conflict",
  "forbidden",
  "rejected",
];
const FINISHED_STATUSES: readonly string[] = [
  "completed",
  "failed",
  "canceled",
];

function receiptLabel(
  action: RunControl["action"],
  outcome: Exclude<Receipt, "idle">,
  runStatus: string | null,
  alreadyFinished: boolean,
) {
  if (action !== "cancel") return receiptLabels[outcome];
  if (outcome === "accepted" && runStatus === "canceled") {
    return "tasks.controls.cancelDone";
  }
  if (REFUSED_OUTCOMES.includes(outcome)) {
    return alreadyFinished ||
        (runStatus !== null && FINISHED_STATUSES.includes(runStatus))
      ? "tasks.controls.cancelRefusedFinished"
      : "tasks.controls.cancelRefusedRunning";
  }
  return receiptLabels[outcome];
}

/**
 * The run's actions (#57, run section redesign): a primary Resume button while
 * the run is paused, and one "Run actions" menu that lists only what the server
 * allows, so there is nothing faded and nothing to explain. Admission receipts
 * are not worker effects; rendered run state comes from GET.
 */
export function TaskRunControls(
  { taskId, runId, enabled, paused, onReceipt, onStartAgain, restartAsk = 0 }: {
    taskId: string;
    runId: string;
    enabled: boolean;
    /** The run is paused: Resume run is the primary button. */
    paused: boolean;
    onReceipt: (event: RunTimelineEvent) => void;
    onStartAgain?: () => void;
    restartAsk?: number;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const { translate: t, locale, timeZone } = useI18n();
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, runId),
    enabled: enabled && scope.organizationId !== null,
  });
  const [receipt, setReceipt] = useState<Receipt>("idle");
  const [receiptKey, setReceiptKey] = useState<
    ReturnType<typeof receiptLabel> | null
  >(null);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState<
    "cancel" | "restart" | null
  >(null);
  const intentRef = useRef<Intent | null>(null);
  const pending = useRef<AbortController | null>(null);
  const receiptSequence = useRef(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const online = useConnectivity() === "online";
  const authority =
    `${scope.sessionGeneration}:${scope.organizationId}:${taskId}:${runId}`;
  const currentAuthority = useRef(authority);
  currentAuthority.current = authority;
  useEffect(() => {
    return () => {
      pending.current?.abort();
    };
  }, []);
  const seenRestartAsk = useRef(restartAsk);
  const [restartNote, setRestartNote] = useState<
    "unavailable" | "unknown" | null
  >(null);
  useEffect(() => {
    if (restartAsk === seenRestartAsk.current) return;
    seenRestartAsk.current = restartAsk;
    if (offersRestart && canControl && receipt !== "pending") {
      setRestartNote(null);
      setConfirmCancel("restart");
    } else {
      setRestartNote("unavailable");
    }
  }, [restartAsk]);

  const refreshWinner = async () => {
    setRefreshFailed(false);
    try {
      await cache.invalidateQueries({
        predicate: ({ queryKey: key }) => {
          if (
            key[0] !== "protected" || key[1] !== scope.sessionGeneration ||
            key[2] !== scope.organizationId
          ) return false;
          const input = key[4];
          if (typeof input !== "object" || input === null) return false;
          return ("id" in input && input.id === taskId) ||
            ("taskId" in input && input.taskId === taskId) ||
            ("runId" in input && input.runId === runId);
        },
      }, { throwOnError: true });
    } catch {
      if (currentAuthority.current === authority) setRefreshFailed(true);
    }
  };

  const submit = async (
    action: RunControl["action"],
  ): Promise<Receipt | undefined> => {
    if (
      pending.current || !scope.organizationId || !enabled || !navigator.onLine
    ) return;
    const previous = intentRef.current;
    if (
      previous && (receipt !== "unknown" || previous.input.action !== action)
    ) return;
    if (
      !previous && (capabilities.isError || capabilities.isFetching ||
        !capabilities.data?.actions.some((item) =>
          item.action === action && item.canRequest
        ))
    ) return;
    const next = previous ?? { key: crypto.randomUUID(), input: { action } };
    intentRef.current = next;
    setIntent(next);
    const controller = new AbortController();
    pending.current = controller;
    setReceipt("pending");
    let outcome: Receipt = "unknown";
    let alreadyFinished = false;
    let acceptedStatus: string | null = null;
    try {
      const result = await api.controlRun({
        organizationId: scope.organizationId,
        runId,
        input: next.input,
        idempotencyKey: next.key,
        signal: controller.signal,
      });
      if (result.ok) {
        if (result.data.id === runId && result.data.taskId === taskId) {
          outcome = "accepted";
          acceptedStatus = result.data.status;
        }
      } else if (result.error.kind === "problem") {
        const problem = result.error.problem;
        alreadyFinished = problem.code === "ALREADY_TERMINAL";
        if (
          !problem.retryable && problem.status >= 400 && problem.status < 500 &&
          problem.status !== 408 && problem.status !== 429
        ) {
          outcome = problem.status === 403
            ? "forbidden"
            : problem.status === 409 || problem.status === 412
            ? "conflict"
            : "rejected";
        }
      }
    } catch {
      // An interrupted or malformed transport response cannot prove non-admission.
    }
    if (controller.signal.aborted || currentAuthority.current !== authority) {
      return;
    }
    await refreshWinner();
    if (controller.signal.aborted || currentAuthority.current !== authority) {
      return;
    }
    const refreshedStatus =
      cache.getQueryData(runQueryOptions(api, scope, runId).queryKey)?.status ??
        acceptedStatus;
    const label = receiptLabel(
      action,
      outcome,
      refreshedStatus,
      alreadyFinished,
    );
    onReceipt({
      id: `receipt:${next.key}:${++receiptSequence.current}`,
      scope: "control",
      title: t(`tasks.controls.requested.${action}`, {
        time: formatDate(new Date(), locale, {
          timeZone,
          timeStyle: "short",
        }),
      }),
      description: t(label),
    });
    pending.current = null;
    // Only an outcome that is not confirmed keeps its request: the refreshed
    // capabilities decide what is offered next, so the menu is never stuck on
    // a request that was answered.
    if (outcome !== "unknown") {
      intentRef.current = null;
      setIntent(null);
    }
    setReceiptKey(label);
    setReceipt(outcome);
    return outcome;
  };

  const forbidden = capabilities.error?.kind === "problem" &&
    capabilities.error.problem.status === 403;
  const allowed = (action: RunControl["action"]) =>
    capabilities.data?.actions.some((item) =>
      item.action === action && item.canRequest
    ) === true;
  const busy = receipt === "pending" || capabilities.isFetching;
  const canControl = enabled && online && !forbidden;
  const showResume = canControl && paused && allowed("resume");
  const unconfirmed = receipt === "unknown" && intent !== null;
  const offersRestart = onStartAgain !== undefined && allowed("cancel");
  const items = !canControl ? [] : [
    ...(offersRestart
      ? [{
        id: "restart",
        label: t("tasks.controls.menu.restart"),
        disabled: busy || (receipt === "unknown" && !unconfirmed),
      }]
      : []),
    ...MENU_ACTIONS.filter(allowed).map((action) => ({
      id: action,
      label: t(`tasks.controls.menu.${action}`),
      disabled: busy || (receipt === "unknown" && !unconfirmed),
      ...(action === "cancel" ? { tone: "danger" as const } : {}),
    })),
    // Only after a request whose outcome is not confirmed, or when what the
    // server allows could not be read.
    ...(unconfirmed || capabilities.isError
      ? [{
        id: "check",
        label: t("tasks.controls.menu.refresh"),
        disabled: receipt === "pending",
      }]
      : []),
  ];
  const onSelect = (id: string) => {
    setMenuOpen(false);
    if (id === "cancel" || id === "restart") {
      setConfirmCancel(id);
    } else if (id === "check") {
      if (unconfirmed && intent !== null) void submit(intent.input.action);
      else void capabilities.refetch();
    } else if (id === "pause" || id === "interrupt") {
      void submit(id);
    }
  };
  const confirm = async () => {
    const restarting = confirmCancel === "restart";
    setConfirmCancel(null);
    const outcome = await submit("cancel");
    if (restarting && outcome === "accepted") {
      onStartAgain?.();
      return;
    }
    if (restarting) {
      setRestartNote(outcome === "unknown" ? "unknown" : "unavailable");
    }
    // After Cancel run, focus goes to the run line's heading.
    focusAfterPaint(() => document.getElementById(HEADING_ID));
  };

  return (
    <>
      {(showResume || items.length > 0) && (
        <InRunDock place="actions">
          <div
            data-buttons={showResume ? "two" : "one"}
            data-placement="end"
            className="flex items-center gap-1"
          >
            {showResume && (
              <Button
                size="sm"
                className="pointer-coarse:h-11"
                disabled={busy}
                onClick={() => void submit("resume")}
              >
                {t("tasks.controls.menu.resume")}
              </Button>
            )}
            {items.length > 0 && (
              <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground pointer-coarse:h-11"
                  >
                    {t("tasks.controls.menu.label")}
                    <ChevronDownIcon aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  side="top"
                  aria-label={t("tasks.controls.menu.label")}
                  data-ui-region="run-actions"
                  className="font-sans"
                >
                  {items.map((item) => (
                    <DropdownMenuItem
                      key={item.id}
                      disabled={item.disabled}
                      variant={"tone" in item ? "destructive" : "default"}
                      className="pointer-coarse:min-h-11"
                      onSelect={() => onSelect(item.id)}
                    >
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </InRunDock>
      )}
      <span
        aria-atomic="true"
        aria-live="polite"
        data-testid="run-control-receipt"
        role="status"
        className="sr-only"
      >
        {receipt === "idle" ? null : t(
          receipt === "pending" || receiptKey === null
            ? receiptLabels[receipt]
            : receiptKey,
        )}
      </span>
      {refreshFailed && (
        <p className="text-xs text-muted-foreground">
          {t("tasks.controls.refreshFailed")}
        </p>
      )}
      {restartNote === null ? null : (
        <p
          data-restart="note"
          role="status"
          className="text-xs text-muted-foreground"
        >
          {t(
            restartNote === "unknown"
              ? "tasks.controls.restartUnknown"
              : "tasks.controls.restartUnavailable",
          )}
        </p>
      )}
      <Dialog
        onOpenChange={(open) => !open && setConfirmCancel(null)}
        open={confirmCancel !== null}
      >
        <DialogContent
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          role="alertdialog"
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>
              {t(
                confirmCancel === "restart"
                  ? "tasks.controls.restartDialog.title"
                  : "tasks.controls.cancelDialog.title",
              )}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            {t(
              confirmCancel === "restart"
                ? "tasks.controls.restartDialog.body"
                : "tasks.controls.cancelDialog.body",
            )}
          </p>
          <DialogFooter>
            <Button
              onClick={() => setConfirmCancel(null)}
              variant="outline"
            >
              {t("tasks.controls.cancelDialog.keep")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => void confirm()}
              variant="destructive"
            >
              {t(
                confirmCancel === "restart"
                  ? "tasks.controls.restartDialog.confirm"
                  : "tasks.controls.cancelDialog.confirm",
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
