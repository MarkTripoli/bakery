import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { RouterLink } from "../app/router-link.tsx";
import { AppDialog } from "@/components/app-dialog";
import { Button } from "@/components/ui/button";
import {
  BodyText,
  MentionNotice,
  MutedText,
} from "@/components/mentions/mention-parts";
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
    <UI.Badge tone={SIGN_IN_STATUS_TONE[row.status]}>
      {say(SIGN_IN_STATUS_KEY[row.status])}
    </UI.Badge>
  );
  const machineLink = (row: ProviderSignIn) => (
    <RouterLink
      to="/machines/$machineId/accounts"
      params={{ machineId: row.workerHostId }}
      search={{}}
      variant="sentence"
    >
      {row.machineName}
    </RouterLink>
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
            <UI.VisuallyHidden>
              {say("settings.signIns.moreAbout", named)}
            </UI.VisuallyHidden>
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
      <UI.Stack gap="none" role="list" aria-label={caption}>
        {rows.map((row) => (
          <div key={row.id} role="listitem" data-sign-in={row.id}>
            <UI.StackedRow
              flush
              title={`${personOf(row)} · ${agentOf(row)}`}
              status={badge(row)}
            >
              <UI.Text variant="caption">
                {showMachine ? <>{machineLink(row)}{" · "}</> : null}
                {planOf(row)}
              </UI.Text>
              {lineOf(row) === null
                ? null
                : <UI.Text variant="caption">{lineOf(row)}</UI.Text>}
              <UI.Text variant="caption">{checkedLine(row)}</UI.Text>
              {menu(row)}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }
  return (
    <UI.DataTable<ProviderSignIn>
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
            <UI.CellStack
              title={personOf(row)}
              detail={lineOf(row) ?? undefined}
            />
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
    <AppDialog
      alert
      busy={busyId !== null}
      onOpenChange={(next) => !next && changes.dismiss()}
      open
      title={say(`settings.signIns.${pending.kind}.title`, named)}
      footer={
        <>
          <Button variant="outline" onClick={changes.dismiss}>
            {say("core.actions.cancel")}
          </Button>
          <Button
            variant={pending.kind === "signOut" ? "destructive" : "default"}
            disabled={busyId !== null}
            onClick={() => void changes.confirm()}
          >
            {say(`settings.signIns.${pending.kind}.confirm`)}
          </Button>
        </>
      }
    >
      <BodyText>{say(`settings.signIns.${pending.kind}.body`, named)}</BodyText>
      {offline
        ? (
          <MutedText>
            {say("machines.accounts.signOut.offline", {
              machine: pending.row.machineName,
            })}
          </MutedText>
        )
        : null}
      {failed
        ? (
          <MentionNotice tone="error">
            {say("settings.signIns.actionFailed")}
          </MentionNotice>
        )
        : null}
    </AppDialog>
  );
}
