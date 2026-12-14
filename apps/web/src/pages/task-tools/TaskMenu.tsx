import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  LinkIcon,
  NetworkIcon,
  SquareIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBakeryApi } from "../../api/context.tsx";
import {
  runControlCapabilitiesQueryOptions,
  runQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { downloadPatch, type TaskPatch } from "./useTaskPatch.ts";
import {
  type PlanningOnlyControl,
  PlanningOnlyItem,
} from "../task-conversation/PlanningOnly.tsx";
import { cn } from "@/lib/utils";

type MenuNotice =
  | "idCopied"
  | "linkCopied"
  | "copyFailed"
  | "stopFailed"
  | null;

export function TaskMenu(
  { onCoordination, patch, planning, reference, runId, taskId }: Readonly<{
    taskId: string;
    reference: string;
    runId: string | null;
    patch: TaskPatch;
    onCoordination: (() => void) | null;
    planning?: PlanningOnlyControl;
  }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<MenuNotice>(null);
  useEffect(() => {
    if (notice === null) return;
    const timer = globalThis.setTimeout(
      () => setNotice(null),
      notice === "idCopied" || notice === "linkCopied" ? 2_500 : 6_000,
    );
    return () => globalThis.clearTimeout(timer);
  }, [notice]);
  const run = useQuery({
    ...runQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && scope.organizationId !== null,
  });
  const runBelongsToTask = !run.isError && run.data?.taskId === taskId;
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && scope.organizationId !== null &&
      runBelongsToTask,
  });
  const canStop =
    capabilities.data?.actions.some((item) =>
      item.action === "cancel" && item.canRequest
    ) === true;
  const copy = async (text: string, done: MenuNotice) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(done);
    } catch {
      setNotice("copyFailed");
    }
  };
  const stop = async () => {
    if (runId === null || scope.organizationId === null) return;
    setStopping(true);
    const result = await api.controlRun({
      organizationId: scope.organizationId,
      runId,
      input: { action: "cancel" },
      idempotencyKey: crypto.randomUUID(),
    });
    setStopping(false);
    setConfirmStop(false);
    if (!result.ok) setNotice("stopFailed");
    void cache.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === scope.organizationId,
    });
  };
  return (
    <div className="relative flex">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("tasks.menu.label")}
            title={t("tasks.menu.label")}
            className="pointer-coarse:size-11"
            data-ui-region="task-menu"
          >
            <EllipsisIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label={t("tasks.menu.label")}
          className="w-72"
        >
          <DropdownMenuItem onSelect={() => void copy(taskId, "idCopied")}>
            <CopyIcon aria-hidden="true" />
            {t("tasks.menu.copyTaskId", { reference })}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void copy(globalThis.location.href, "linkCopied")}
          >
            <LinkIcon aria-hidden="true" />
            {t("tasks.menu.copyLink")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={patch.state !== "ready"}
            onSelect={() => {
              if (patch.state === "ready") downloadPatch(patch);
            }}
          >
            <DownloadIcon aria-hidden="true" />
            {t("tasks.menu.downloadPatch")}
          </DropdownMenuItem>
          {onCoordination === null
            ? null
            : (
              <DropdownMenuItem onSelect={() => onCoordination()}>
                <NetworkIcon aria-hidden="true" />
                {t("tasks.conversation.coordination.link")}
              </DropdownMenuItem>
            )}
          {planning
            ? (
              <>
                <DropdownMenuSeparator />
                <PlanningOnlyItem control={planning} />
              </>
            )
            : null}
          {canStop
            ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => setConfirmStop(true)}
                >
                  <SquareIcon aria-hidden="true" />
                  {t("tasks.menu.stop")}
                </DropdownMenuItem>
              </>
            )
            : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <span
        aria-live="polite"
        role="status"
        className={notice === null ? "sr-only" : cn(
          "absolute top-full right-0 z-50 mt-1.5 w-max max-w-64 rounded-md border bg-popover px-2.5 py-1.5 text-xs leading-snug shadow-md",
          notice === "copyFailed" || notice === "stopFailed"
            ? "text-destructive"
            : "text-popover-foreground",
        )}
      >
        {notice === null ? null : t(`tasks.menu.${notice}`)}
      </span>
      <Dialog open={confirmStop} onOpenChange={setConfirmStop}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("tasks.controls.cancelDialog.title")}</DialogTitle>
            <DialogDescription>
              {t("tasks.controls.cancelDialog.body")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setConfirmStop(false)}>
              {t("tasks.controls.cancelDialog.keep")}
            </Button>
            <Button
              variant="destructive"
              disabled={stopping}
              onClick={() => void stop()}
            >
              {t("tasks.controls.cancelDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
