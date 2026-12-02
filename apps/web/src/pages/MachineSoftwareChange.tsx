import * as UI from "@bakery/ui";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { agentOfKey } from "./machine-agents.ts";
import { isCancelable, type OperationCard } from "./machine-maintenance.ts";
import type { SoftwareChange } from "./machine-software-change.ts";

function message(
  translate: Translator,
  key: string,
  arguments_?: MessageArguments,
): string {
  return translate(key as MessageKey, arguments_);
}

export function softwareName(translate: Translator, key: string): string {
  const agent = agentOfKey(key);
  return agent ? message(translate, `machines.agent.${agent}`) : key;
}

type CardView = Readonly<{
  tone: "information" | "success" | "warning" | "error";
  title: string;
  body: string | null;
}>;

function cardView(
  translate: Translator,
  card: OperationCard,
  machine: string,
  oldVersion: string | null,
  formatDate: (value: string) => string,
): CardView {
  const name = softwareName(translate, card.name);
  const say = (key: string, arguments_?: MessageArguments) =>
    message(translate, `machines.software.op.${key}`, arguments_);
  switch (card.kind) {
    case "working":
      return {
        tone: "information",
        title: say("working.title", { name, version: card.version }),
        body: say("working.body"),
      };
    case "waitingForIdle":
      return {
        tone: "information",
        title: say("waiting.title"),
        body: say("waiting.body", { name, machine }),
      };
    case "waitedTooLong":
      return {
        tone: "warning",
        title: say("waited.title"),
        body: say("waited.body", { machine, time: formatDate(card.since) }),
      };
    case "unknown":
      return {
        tone: "warning",
        title: say("unknown.title", { name }),
        body: say("unknown.body"),
      };
    case "succeeded":
      return {
        tone: "success",
        title: say("succeeded.title", { name, version: card.version }),
        body: null,
      };
    case "failed":
      return {
        tone: "error",
        title: say("failed.title", { name }),
        body: [
          say(`failed.${card.reason}`, { machine }),
          oldVersion === null
            ? null
            : say("failed.stillRuns", { name, version: oldVersion }),
        ].filter((line) => line !== null).join(" "),
      };
    case "canceledRetired":
      return {
        tone: "information",
        title: say("canceled.title"),
        body: say("canceled.retired", { machine }),
      };
    case "canceled":
      return {
        tone: "information",
        title: say("canceled.title"),
        body: say("canceled.person", { date: formatDate(card.at) }),
      };
    case "expired":
      return {
        tone: "information",
        title: say("expired.title"),
        body: say("expired.body", { machine }),
      };
  }
}

export function SoftwareOperationCard(
  { change, machine, oldVersion, isAdmin, formatDate }: Readonly<{
    change: SoftwareChange;
    machine: string;
    oldVersion: string | null;
    isAdmin: boolean;
    formatDate: (value: string) => string;
  }>,
) {
  const { translate } = useI18n();
  const card = change.card;
  if (card === null) return null;
  const view = cardView(translate, card, machine, oldVersion, formatDate);
  const retry = card.kind === "failed" || card.kind === "expired";
  const action = !isAdmin ? undefined : isCancelable(card)
    ? (
      <UI.Button
        variant="secondary"
        loading={change.busy}
        onClick={() => void change.cancelOperation()}
      >
        {message(translate, "machines.software.op.cancel")}
      </UI.Button>
    )
    : retry
    ? (
      <UI.Button variant="secondary" onClick={change.tryAgain}>
        {message(translate, "machines.software.op.tryAgain")}
      </UI.Button>
    )
    : undefined;
  return (
    <UI.AlertBanner
      tone={view.tone}
      role="status"
      action={action}
      data-testid="machine-software-operation"
      data-phase={card.kind}
    >
      <UI.Stack gap="compact">
        <UI.Text variant="strong">{view.title}</UI.Text>
        {view.body === null ? null : <UI.Text>{view.body}</UI.Text>}
      </UI.Stack>
    </UI.AlertBanner>
  );
}

export function SoftwareNotice(
  { change }: Readonly<{ change: SoftwareChange }>,
) {
  const { translate } = useI18n();
  if (change.notice === null) return null;
  return (
    <UI.Text variant="error" role="alert">
      {message(
        translate,
        change.notice === "inProgress"
          ? "machines.software.notice.inProgress"
          : change.notice === "readFailed"
          ? "machines.software.notice.readFailed"
          : "machines.software.notice.failed",
      )}
    </UI.Text>
  );
}

export function SoftwareConfirm(
  { change, machine, offline }: Readonly<{
    change: SoftwareChange;
    machine: string;
    offline: boolean;
  }>,
) {
  const { translate } = useI18n();
  const pending = change.pending;
  const name = pending === null ? "" : softwareName(translate, pending.name);
  return (
    <UI.AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) change.dismiss();
      }}
      variant="security"
      title={message(translate, "machines.software.confirm.title", {
        name,
        version: pending?.version ?? "",
      })}
      cancelAction={
        <UI.Button variant="secondary" onClick={change.dismiss}>
          {message(translate, "machines.software.confirm.cancel")}
        </UI.Button>
      }
      confirmAction={
        <UI.Button
          loading={change.busy}
          onClick={() => void change.confirm()}
        >
          {message(translate, "machines.software.confirm.update")}
        </UI.Button>
      }
    >
      <UI.Stack gap="compact">
        <UI.Text>
          {message(translate, "machines.software.confirm.body", { machine })}
        </UI.Text>
        {pending?.external
          ? (
            <UI.Text>
              {message(translate, "machines.software.confirm.external", {
                name,
              })}
            </UI.Text>
          )
          : null}
        {offline
          ? (
            <UI.Text>
              {message(translate, "machines.software.confirm.offline", {
                machine,
              })}
            </UI.Text>
          )
          : null}
      </UI.Stack>
    </UI.AlertDialog>
  );
}
