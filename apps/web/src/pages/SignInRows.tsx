import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { LoadingButton } from "@/components/loading-button";
import { ConfirmDialog, Notice } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { InlineRouterLink } from "../app/router-link.tsx";
import { type ReactNode, useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import type { ProviderSignIn } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  agentNameKey,
  changeLine,
  planLabel,
  SIGN_IN_STATUS_KEY,
  SIGN_IN_STATUS_TONE,
  signInMenu,
  type SignInMenuId,
} from "./agent-sign-ins.ts";
import { AccountMenu } from "./AccountMenu.tsx";
import { changedWhen } from "./library/skills-state.ts";

type PendingChange = Readonly<
  { kind: "turnOff" | "signOut"; row: ProviderSignIn }
>;

export type SignInChanges = Readonly<{
  pending: PendingChange | null;
  busyId: string | null;
  failed: boolean;
  turnOn: (row: ProviderSignIn) => Promise<void>;
  ask: (kind: PendingChange["kind"], row: ProviderSignIn) => void;
  dismiss: () => void;
  confirm: () => Promise<void>;
}>;

export function useSignInChanges(
  organizationId: string | null,
  onChanged: () => Promise<unknown>,
): SignInChanges {
  const api = useBakeryApi();
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const act = async (
    row: ProviderSignIn,
    run: (organization: string) => Promise<{ readonly ok: boolean }>,
  ) => {
    if (organizationId === null || busyId !== null) return;
    setBusyId(row.id);
    setFailed(false);
    try {
      const result = await run(organizationId);
      if (!result.ok) {
        setFailed(true);
        return;
      }
      setPending(null);
      await onChanged();
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };
  const target = (organization: string, row: ProviderSignIn) => ({
    organizationId: organization,
    workerId: row.workerHostId,
    bindingId: row.id,
    idempotencyKey: crypto.randomUUID(),
  });

  return {
    pending,
    busyId,
    failed,
    turnOn: (row) =>
      act(
        row,
        (organization) =>
          api.workerProviderBindings.enable(target(organization, row)),
      ),
    ask: (kind, row) => {
      setFailed(false);
      setPending({ kind, row });
    },
    dismiss: () => {
      if (busyId === null) setPending(null);
    },
    confirm: () => {
      if (pending === null) return Promise.resolve();
      const { kind, row } = pending;
      return act(
        row,
        (organization) =>
          kind === "turnOff"
            ? api.workerProviderBindings.disable(target(organization, row))
            : api.workerProviderBindings.signOut(target(organization, row)),
      );
    },
  };
}

function useWords() {
  const { translate, locale, timeZone } = useI18n();
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
  const time = (value: string | null) =>
    value === null
      ? say("machines.never")
      : changedWhen(value, new Date(), locale, timeZone);
  const agentOf = (row: Pick<ProviderSignIn, "agentKey">) => {
    const key = agentNameKey(row.agentKey);
    return key === null ? row.agentKey : say(key);
  };
  return { say, time, agentOf };
}

export function SignInRows(
  { rows, showMachine, phone, caption, emptyMessage, me, changes, mineAction }:
    {
      readonly rows: readonly ProviderSignIn[];
      readonly showMachine: boolean;
      readonly phone: boolean;
      readonly caption: string;
      readonly emptyMessage: string;
      readonly me: string | null;
      readonly changes: SignInChanges;
      readonly mineAction: (row: ProviderSignIn) => ReactNode;
    },
) {
  const { say, time, agentOf } = useWords();
  const personOf = (row: ProviderSignIn) =>
    row.mine ? say("settings.signIns.you") : row.personName;
  const badge = (row: ProviderSignIn) => (
    <ToneBadge tone={SIGN_IN_STATUS_TONE[row.status]}>
      {say(SIGN_IN_STATUS_KEY[row.status])}
    </ToneBadge>
  );
  const machineLink = (row: ProviderSignIn) => (
    <InlineRouterLink
      to="/machines/$machineId/accounts"
      params={{ machineId: row.workerHostId }}
      search={{}}
    >
      {row.machineName}
    </InlineRouterLink>
  );
  const lineOf = (row: ProviderSignIn) => {
    const words = changeLine(row, me, time);
    return words === null ? null : say(words.key, words.values);
  };
  const planOf = (row: ProviderSignIn) =>
    planLabel(row) ?? say("settings.signIns.planUnknown");
  const checkedOf = (row: ProviderSignIn) =>
    row.lastCheckedAt === null
      ? say("machines.accounts.neverChecked")
      : time(row.lastCheckedAt);
  const checkedLine = (row: ProviderSignIn) =>
    row.lastCheckedAt === null
      ? say("machines.accounts.neverChecked")
      : say("machines.accounts.checked", { time: time(row.lastCheckedAt) });
  const menu = (row: ProviderSignIn) => {
    if (row.mine) return mineAction(row);
    const items = signInMenu(row).map((id: SignInMenuId) => ({
      id,
      label: say(`settings.signIns.menu.${id}`),
      disabled: changes.busyId !== null,
    }));
    const named = { person: row.personName, agent: agentOf(row) };
    return (
      <AccountMenu
        label={say("settings.signIns.moreNamed", named)}
        trigger={
          <>
            {say("machines.accounts.more")}
            <span className="sr-only">
              {say("settings.signIns.moreAbout", named)}
            </span>
          </>
        }
        items={items}
        onSelect={(id) => {
          if (id === "turnOn") void changes.turnOn(row);
          else changes.ask(id === "turnOff" ? "turnOff" : "signOut", row);
        }}
      />
    );
  };

  if (phone) {
    return (
      <ul
        aria-label={caption}
        className="m-0 flex min-w-0 list-none flex-col divide-y p-0"
      >
        {rows.map((row) => (
          <li
            key={row.id}
            data-sign-in={row.id}
            className="flex min-w-0 flex-col gap-1 py-3 text-sm"
          >
            <div className="flex min-w-0 items-start justify-between gap-3">
              <span className="min-w-0 font-medium break-words">
                {`${personOf(row)} · ${agentOf(row)}`}
              </span>
              {badge(row)}
            </div>
            <span className="text-xs text-muted-foreground">
              {showMachine ? <>{machineLink(row)}{" · "}</> : null}
              {planOf(row)}
            </span>
            {lineOf(row) === null
              ? null
              : (
                <span className="text-xs text-muted-foreground">
                  {lineOf(row)}
                </span>
              )}
            <span className="text-xs text-muted-foreground">
              {checkedLine(row)}
            </span>
            <div>{menu(row)}</div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <DataTable<ProviderSignIn>
      caption={caption}
      captionHidden
      variant="ruled"
      rowSize="double"
      rows={[...rows]}
      state="ready"
      emptyMessage={emptyMessage}
      getRowKey={(row) => row.id}
      getRowAttributes={(row) => ({ "data-sign-in": row.id })}
      columns={[
        {
          id: "person",
          header: say("settings.signIns.col.person"),
          cell: (row) => (
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium break-words">{personOf(row)}</span>
              {lineOf(row) === null
                ? null
                : (
                  <span className="text-xs text-muted-foreground">
                    {lineOf(row)}
                  </span>
                )}
            </div>
          ),
        },
        {
          id: "agent",
          header: say("settings.signIns.col.agent"),
          cell: agentOf,
        },
        {
          id: "plan",
          header: say("settings.signIns.col.plan"),
          cell: planOf,
        },
        ...(showMachine
          ? [{
            id: "machine",
            header: say("settings.signIns.col.machine"),
            cell: machineLink,
          }]
          : []),
        {
          id: "status",
          header: say("settings.signIns.col.status"),
          cell: badge,
        },
        {
          id: "checked",
          width: "14%",
          header: say("settings.signIns.col.checked"),
          cell: checkedOf,
        },
        {
          id: "action",
          width: "14%",
          align: "end" as const,
          header: say("settings.signIns.col.action"),
          cell: menu,
        },
      ]}
    />
  );
}

export function SignInChangeDialog(
  { changes, offline = false }: {
    readonly changes: SignInChanges;
    readonly offline?: boolean;
  },
) {
  const { say, agentOf } = useWords();
  const { pending, busyId, failed } = changes;
  if (pending === null) return null;
  const named = {
    person: pending.row.personName,
    agent: agentOf(pending.row),
    machine: pending.row.machineName,
  };
  return (
    <ConfirmDialog
      open
      busy={busyId !== null}
      onOpenChange={(next) => !next && changes.dismiss()}
      title={say(`settings.signIns.${pending.kind}.title`, named)}
      cancelAction={
        <Button type="button" variant="outline" onClick={changes.dismiss}>
          {say("core.actions.cancel")}
        </Button>
      }
      confirmAction={
        <LoadingButton
          type="button"
          variant={pending.kind === "signOut" ? "destructive" : "default"}
          loading={busyId !== null}
          onClick={() => void changes.confirm()}
        >
          {say(`settings.signIns.${pending.kind}.confirm`)}
        </LoadingButton>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-foreground">
          {say(`settings.signIns.${pending.kind}.body`, named)}
        </p>
        {offline
          ? (
            <p>
              {say("machines.accounts.signOut.offline", {
                machine: pending.row.machineName,
              })}
            </p>
          )
          : null}
        {failed
          ? <Notice tone="error">{say("settings.signIns.actionFailed")}</Notice>
          : null}
      </div>
    </ConfirmDialog>
  );
}
