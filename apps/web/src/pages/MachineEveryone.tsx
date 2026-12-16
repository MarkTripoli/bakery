import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NothingHereState } from "@/components/states";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useBakeryApi } from "../api/context.tsx";
import type { ProviderSignIn } from "../api/client.ts";
import { machineSignInsQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SIGN_IN_PAGE_SIZE } from "./agent-sign-ins.ts";
import {
  SignInChangeDialog,
  SignInRows,
  useSignInChanges,
} from "./SignInRows.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

export function MachineEveryone(
  { machineId, machineName, offline, mineAction }: {
    readonly machineId: string;
    readonly machineName: string;
    readonly offline: boolean;
    readonly mineAction: (row: ProviderSignIn) => ReactNode;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const me = useSession().identity?.principalId ?? null;
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const list = useInfiniteQuery(
    machineSignInsQueryOptions(api, scope, machineId, SIGN_IN_PAGE_SIZE),
  );
  const changes = useSignInChanges(scope.organizationId, async () => {
    await queryClient.invalidateQueries({
      queryKey: ["workerProviderBindings"],
      refetchType: "all",
    });
    await list.refetch();
  });
  const rows = (list.data?.pages ?? []).flatMap((page) => page.items);

  if (list.isError) {
    return (
      <ArtifactNotice
        tone="error"
        action={
          <Button variant="outline" onClick={() => void list.refetch()}>
            {say("machines.accounts.retry")}
          </Button>
        }
      >
        {say("settings.signIns.loadFailed")}
      </ArtifactNotice>
    );
  }
  if (list.isPending) {
    return (
      <LoadingArea>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
          <Skeleton className="h-4 w-full motion-reduce:animate-none" />
        </div>
      </LoadingArea>
    );
  }
  if (rows.length === 0) {
    return (
      <NothingHereState
        size="panel"
        title={say("settings.signIns.empty.title")}
        description={say("machines.accounts.everyone.empty", {
          machine: machineName,
        })}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="machine-everyone">
      <p className="text-sm">{say("machines.accounts.everyone.lead")}</p>
      {offline
        ? (
          <p className="text-sm text-foreground/70">
            {say("machines.accounts.everyone.offline", {
              machine: machineName,
            })}
          </p>
        )
        : null}
      {changes.failed && changes.pending === null
        ? (
          <ArtifactNotice tone="error">
            {say("settings.signIns.actionFailed")}
          </ArtifactNotice>
        )
        : null}
      <SignInRows
        rows={rows}
        showMachine={false}
        phone={phone}
        caption={say("machines.accounts.everyone.caption", {
          machine: machineName,
        })}
        emptyMessage={say("settings.signIns.noMatch")}
        me={me}
        changes={changes}
        mineAction={mineAction}
      />
      {list.hasNextPage
        ? (
          <Button
            className="self-start"
            variant="outline"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {say("settings.signIns.more")}
          </Button>
        )
        : null}
      <SignInChangeDialog changes={changes} offline={offline} />
    </div>
  );
}
