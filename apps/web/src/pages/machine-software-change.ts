import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import type { WorkerMaintenanceResponse } from "../api/client.ts";
import { workerMaintenanceListQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  currentOperation,
  isOpenOperation,
  type OperationCard,
  operationCard,
} from "./machine-maintenance.ts";

export type PendingChange = Readonly<{
  name: string;
  version: string;
  replaces?: string;
  external?: boolean;
}>;

export type ChangeNotice = "inProgress" | "failed" | "readFailed" | null;

export type SoftwareChange = Readonly<{
  card: OperationCard | null;
  operations: readonly WorkerMaintenanceResponse[];
  pending: PendingChange | null;
  notice: ChangeNotice;
  busy: boolean;
  readFailed: boolean;
  readRetrying: boolean;
  retryRead: () => void;
  ask: (change: PendingChange) => void;
  dismiss: () => void;
  confirm: () => Promise<void>;
  cancelOperation: () => Promise<void>;
  tryAgain: () => void;
}>;

const OPEN_OPERATION_POLL_MS = 5_000;

const REFRESHED = [
  "workerMaintenance.list",
  "workerComponents.list",
  "workers.get",
  "workers.list",
] as const;

export function useSoftwareChange(machineId: string): SoftwareChange {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const list = useQuery({
    ...workerMaintenanceListQueryOptions(api, scope, machineId),
    refetchInterval: (query) => {
      const operation = currentOperation(
        query.state.data?.items ?? [],
        Date.now(),
      );
      return operation !== null && isOpenOperation(operation)
        ? OPEN_OPERATION_POLL_MS
        : false;
    },
  });
  const operation = currentOperation(list.data?.items ?? [], Date.now());
  const card = operation === null ? null : operationCard(operation);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [notice, setNotice] = useState<ChangeNotice>(null);
  const [busy, setBusy] = useState(false);
  const organizationId = scope.organizationId;
  const refresh = async () => {
    for (const family of REFRESHED) {
      await queryClient.invalidateQueries({
        queryKey: [
          "protected",
          scope.sessionGeneration,
          organizationId ?? "none",
          family,
        ],
      });
    }
  };
  const isBusy = operation !== null && isOpenOperation(operation);
  const ask = (change: PendingChange) => {
    if (list.isError) {
      setNotice("readFailed");
      return;
    }
    if (isBusy && operation?.id !== change.replaces) {
      setNotice("inProgress");
      return;
    }
    setNotice(null);
    setPending(change);
  };
  const confirm = async () => {
    if (!organizationId || pending === null) return;
    setBusy(true);
    if (pending.replaces !== undefined) {
      const canceled = await api.workerMaintenance.cancel({
        organizationId,
        id: machineId,
        operationId: pending.replaces,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!canceled.ok) {
        setBusy(false);
        setPending(null);
        setNotice("failed");
        await refresh();
        return;
      }
    }
    const result = await api.workerMaintenance.changeSoftware({
      organizationId,
      id: machineId,
      verb: "update_component",
      componentKey: pending.name,
      targetVersion: pending.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    setPending(null);
    if (result.ok) setNotice(null);
    else {
      setNotice(
        result.error.kind === "problem" && result.error.problem.status === 409
          ? "inProgress"
          : "failed",
      );
    }
    await refresh();
  };
  const cancelOperation = async () => {
    if (!organizationId || card === null || operation === null) return;
    setBusy(true);
    const result = await api.workerMaintenance.cancel({
      organizationId,
      id: machineId,
      operationId: operation.id,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    setNotice(result.ok ? null : "failed");
    await refresh();
  };
  const tryAgain = () => {
    if (operation === null || operation.targetVersion === null) return;
    ask({
      name: operation.componentKey ?? "",
      version: operation.targetVersion,
    });
  };
  return {
    card,
    operations: list.data?.items ?? [],
    pending,
    notice,
    busy,
    readFailed: list.isError,
    readRetrying: list.isError && list.isFetching,
    retryRead: () =>
      void list.refetch().then((read) => {
        if (!read.isError) {
          setNotice((current) => current === "readFailed" ? null : current);
        }
      }),
    ask,
    dismiss: () => setPending(null),
    confirm,
    cancelOperation,
    tryAgain,
  };
}
