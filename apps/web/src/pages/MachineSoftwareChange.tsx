import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ArtifactAlertDialog } from "./ArtifactPublish.tsx";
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

const TONE_ICON = {
  information: InfoIcon,
  success: CircleCheckIcon,
  warning: TriangleAlertIcon,
  error: TriangleAlertIcon,
} as const;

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
      <Button
        variant="outline"
        disabled={change.busy}
        aria-busy={change.busy || undefined}
        onClick={() => void change.cancelOperation()}
      >
        {change.busy
          ? <Loader2Icon aria-hidden="true" className="animate-spin" />
          : null}
        {message(translate, "machines.software.op.cancel")}
      </Button>
    )
    : retry
    ? (
      <Button variant="outline" onClick={change.tryAgain}>
        {message(translate, "machines.software.op.tryAgain")}
      </Button>
    )
    : undefined;
  const Icon = TONE_ICON[view.tone];
  return (
    <Alert
      variant={view.tone === "error" ? "destructive" : "default"}
      data-variant={view.tone}
      role="status"
      data-testid="machine-software-operation"
      data-phase={card.kind}
    >
      <Icon aria-hidden="true" />
      <AlertDescription className="flex flex-col gap-2 text-foreground">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">{view.title}</p>
          {view.body === null ? null : <p className="text-sm">{view.body}</p>}
        </div>
        {action === undefined
          ? null
          : <div className="flex flex-wrap gap-2">{action}</div>}
      </AlertDescription>
    </Alert>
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
    <ArtifactAlertDialog
      busy={change.busy}
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) change.dismiss();
      }}
      title={message(translate, "machines.software.confirm.title", {
        name,
        version: pending?.version ?? "",
      })}
      cancelAction={
        <Button variant="outline" onClick={change.dismiss}>
          {message(translate, "machines.software.confirm.cancel")}
        </Button>
      }
      confirmAction={
        <Button
          disabled={change.busy}
          aria-busy={change.busy || undefined}
          onClick={() => void change.confirm()}
        >
          {change.busy
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {message(translate, "machines.software.confirm.update")}
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        {pending?.replaces !== undefined
          ? (
            <p className="text-sm">
              {message(translate, "machines.software.confirm.replaces")}
            </p>
          )
          : null}
        <p className="text-sm">
          {message(translate, "machines.software.confirm.body", { machine })}
        </p>
        {pending?.agent
          ? (
            <p className="text-sm text-foreground/70">
              {message(translate, "machines.software.confirm.patience", {
                name,
              })}
            </p>
          )
          : null}
        {pending?.external
          ? (
            <p className="text-sm">
              {message(translate, "machines.software.confirm.external", {
                name,
              })}
            </p>
          )
          : null}
        {offline
          ? (
            <p className="text-sm">
              {message(translate, "machines.software.confirm.offline", {
                machine,
              })}
            </p>
          )
          : null}
      </div>
    </ArtifactAlertDialog>
  );
}
