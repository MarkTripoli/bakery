import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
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
      <UI.InlineNotice tone="error">
        {say("settings.signIns.loadFailed")}{" "}
        <UI.Button variant="secondary" onClick={() => void list.refetch()}>
          {say("machines.accounts.retry")}
        </UI.Button>
      </UI.InlineNotice>
    );
  }
  if (list.isPending) {
    return (
      <LoadingArea>
        <UI.Stack gap="compact">
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
        </UI.Stack>
      </LoadingArea>
    );
  }
  if (rows.length === 0) {
    return (
      <UI.EmptyState
        span="column"
        title={say("settings.signIns.empty.title")}
        description={say("machines.accounts.everyone.empty", {
          machine: machineName,
        })}
      />
    );
  }
  return (
    <UI.Stack gap="standard" data-testid="machine-everyone">
      <UI.Text>{say("machines.accounts.everyone.lead")}</UI.Text>
      {offline
        ? (
          <UI.Text variant="muted">
            {say("machines.accounts.everyone.offline", {
              machine: machineName,
            })}
          </UI.Text>
        )
        : null}
      {changes.failed && changes.pending === null
        ? (
          <UI.InlineNotice tone="error">
            {say("settings.signIns.actionFailed")}
          </UI.InlineNotice>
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
          <UI.Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {say("settings.signIns.more")}
          </UI.Button>
        )
        : null}
      <SignInChangeDialog changes={changes} offline={offline} />
    </UI.Stack>
  );
}
