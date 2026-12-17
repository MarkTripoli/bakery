import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineLink } from "@/components/ui/inline-link";
import { Notice } from "@/components/page-layout";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import {
  ACCOUNT_NOT_YOURS_REASON,
  type BakeryApiClient,
  isAccountNotYours,
} from "../api/client.ts";
import { workerProviderAuthQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import {
  type AgentRow,
  attemptEnded,
  type AttemptFacts,
  dialogView,
  paidPerUse,
  PROVIDER_OF_AGENT,
  SIGN_IN_WORDS,
} from "./machine-agents.ts";
import type { CodingAgent } from "./machine-state.ts";
import { useCopiedFlash } from "../app/use-copied-flash.ts";

function message(
  translate: Translator,
  key: string,
  arguments_?: MessageArguments,
): string {
  return translate(key as MessageKey, arguments_);
}

const SLOT = "\u0001";
function withNode(text: string, node: ReactNode): ReactNode {
  const [before, after] = text.split(SLOT);
  return (
    <>
      {before}
      {node}
      {after ?? ""}
    </>
  );
}
function shownAddress(address: string): string {
  const url = new URL(address);
  return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
}

const agentName = (translate: Translator, agent: CodingAgent) =>
  message(translate, `machines.agent.${agent}`);

type Session = Readonly<{
  row: AgentRow;
  bindingId: string | null;
  attemptId: string | null;
  created: AttemptFacts | null;
  failedToStart: boolean;
  accountNotYours: boolean;
  dialogOpen: boolean;
  before: boolean;
}>;

export type PendingSignIn = Readonly<{
  agent: CodingAgent;
  step: string;
}>;

export type AgentSignIn = Readonly<{
  signIn: (row: AgentRow) => void;
  dialog: ReactNode;
  pending: PendingSignIn | null;
  cancel: () => void;
  resume: () => void;
}>;

const PENDING_STEP: Readonly<Record<string, string>> = {
  codeAndAddress: "machines.signIn.pendingBrowser",
  addressOnly: "machines.signIn.pendingBrowser",
  onMachine: "machines.signIn.pendingMachine",
};

const SUPERSEDED_BY_ACCOUNT_OWNER_REASON = "superseded_by_account_owner";

function resultReason(result: unknown): unknown {
  return typeof result === "object" && result !== null
    ? (result as { reason?: unknown }).reason
    : undefined;
}

function refusedAsNotYours(result: unknown): boolean {
  return resultReason(result) === ACCOUNT_NOT_YOURS_REASON;
}

export function useAgentSignIn(options: {
  api: BakeryApiClient;
  organizationId: string;
  machineId: string;
  machineName: string;
  offline: boolean;
  translate: Translator;
  onChanged: () => Promise<void> | void;
}): AgentSignIn {
  const { api, organizationId, machineId, machineName, translate, onChanged } =
    options;
  const { offline } = options;
  const scope = useProtectedScope();
  const [session, setSession] = useState<Session | null>(null);
  const settled = useRef<string | null>(null);
  const started = useRef(0);
  const live = useRef<number | null>(null);

  const polled = useQuery(
    workerProviderAuthQueryOptions(api, scope, {
      workerId: machineId,
      bindingId: session?.bindingId ?? "",
      authAttemptId: session?.attemptId ?? "",
    }),
  );
  const facts: AttemptFacts | null = session?.created
    ? {
      ...session.created,
      ...(polled.data
        ? {
          state: polled.data.state,
          flow: polled.data.flow ?? session.created.flow,
          challenge: polled.data.challenge ?? session.created.challenge,
          expiresAt: polled.data.expiresAt ?? session.created.expiresAt,
        }
        : {}),
    }
    : null;
  const completionRefusedNotYours = polled.data?.state === "failed" &&
    refusedAsNotYours(polled.data.result);
  const supersededByAnother = polled.data?.state === "canceled" &&
    resultReason(polled.data.result) === SUPERSEDED_BY_ACCOUNT_OWNER_REASON;

  const refocus = useCallback((agent: CodingAgent) => {
    setTimeout(() => {
      const account = document.querySelector<HTMLElement>(
        `[data-agent-account="${agent}"]`,
      );
      account?.setAttribute("tabindex", "-1");
      (document.querySelector<HTMLElement>(
        `[data-agent-signin="${agent}"]`,
      ) ?? account ?? document.querySelector<HTMLElement>(
        "[data-agents-check]",
      ))?.focus();
    }, 50);
  }, []);

  const cancelAttempt = useCallback(
    (bindingId: string, authAttemptId: string) => {
      void api.workerProviderAuth.cancel({
        organizationId,
        workerId: machineId,
        bindingId,
        authAttemptId,
        idempotencyKey: crypto.randomUUID(),
      });
    },
    [api, machineId, organizationId],
  );

  const start = useCallback(
    async (
      row: AgentRow,
      knownBindingId: string | null = null,
    ) => {
      settled.current = null;
      const key = ++started.current;
      live.current = key;
      const mine = () => live.current === key;
      setSession({
        row,
        bindingId: knownBindingId ?? row.binding?.id ?? null,
        attemptId: null,
        created: null,
        failedToStart: false,
        accountNotYours: false,
        dialogOpen: true,
        before: false,
      });
      const failed = (accountNotYours = false) => {
        if (!mine()) return;
        setSession((current) =>
          current && current.row.agent === row.agent
            ? { ...current, failedToStart: true, accountNotYours }
            : current
        );
      };
      let bindingId = knownBindingId ?? row.binding?.id ?? null;
      if (bindingId === null) {
        if (row.componentKey === null || row.billingRoute === undefined) {
          return failed();
        }
        const made = await api.workerProviderBindings.create({
          organizationId,
          workerId: machineId,
          input: {
            componentKey: row.componentKey,
            provider: PROVIDER_OF_AGENT[row.agent],
            billingRoute: row.billingRoute,
            authMode: "host_native",
            credentialLocation: "harness_host",
          },
          idempotencyKey: crypto.randomUUID(),
        });
        if (!made.ok) return failed();
        bindingId = made.data.id;
        const madeId = made.data.id;
        if (mine()) {
          setSession((current) =>
            current && current.row.agent === row.agent
              ? { ...current, bindingId: madeId }
              : current
          );
        }
        void onChanged();
      }
      const created = await api.workerProviderAuth.create({
        organizationId,
        workerId: machineId,
        bindingId,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!created.ok) return failed(isAccountNotYours(created.error));
      if (!mine()) {
        if (!attemptEnded(created.data.state)) {
          cancelAttempt(bindingId, created.data.authAttemptId);
        }
        return;
      }
      setSession((current) =>
        current && current.row.agent === row.agent
          ? {
            ...current,
            bindingId,
            attemptId: created.data.authAttemptId,
            created: {
              flow: created.data.flow,
              state: created.data.state,
              challenge: created.data.challenge,
              instructions: created.data.instructions,
              expiresAt: created.data.expiresAt,
            },
          }
          : current
      );
    },
    [api, cancelAttempt, machineId, onChanged, organizationId],
  );

  const begin = useCallback((row: AgentRow) => {
    settled.current = null;
    live.current = null;
    setSession({
      row,
      bindingId: row.binding?.id ?? null,
      attemptId: null,
      created: null,
      failedToStart: false,
      accountNotYours: false,
      dialogOpen: true,
      before: true,
    });
  }, []);

  const close = useCallback(
    (agent: CodingAgent, cancelOnClose: boolean) => {
      if (
        cancelOnClose && session?.bindingId && session.attemptId &&
        !attemptEnded(facts?.state ?? "pending")
      ) {
        cancelAttempt(session.bindingId, session.attemptId);
      }
      live.current = null;
      setSession(null);
      refocus(agent);
    },
    [
      cancelAttempt,
      facts?.state,
      refocus,
      session?.attemptId,
      session?.bindingId,
    ],
  );

  const hide = useCallback(() => {
    setSession((current) =>
      current ? { ...current, dialogOpen: false } : current
    );
  }, []);
  const state = facts?.state ?? null;
  const agent = session?.row.agent ?? null;
  const attemptId = session?.attemptId ?? null;
  useEffect(() => {
    if (agent === null || state === null || attemptId === null) return;
    if (settled.current === `${attemptId}:${state}`) return;
    if (state === "completed") {
      settled.current = `${attemptId}:${state}`;
      void onChanged();
      return;
    }
    if (state === "canceled" && supersededByAnother) {
      settled.current = `${attemptId}:${state}`;
      setSession((current) =>
        current ? { ...current, dialogOpen: true } : current
      );
      return;
    }
    if (state === "canceled") {
      settled.current = `${attemptId}:${state}`;
      setSession(null);
      refocus(agent);
    }
  }, [
    agent,
    attemptId,
    onChanged,
    refocus,
    state,
    supersededByAnother,
  ]);
  const unusable = Boolean(
    session && !session.failedToStart && session.attemptId && facts &&
      dialogView(facts, Date.now(), session.row.agent).kind === "unusable",
  );
  const unusableHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!unusable || !session?.bindingId || !session.attemptId) return;
    if (unusableHandled.current === session.attemptId) return;
    unusableHandled.current = session.attemptId;
    cancelAttempt(session.bindingId, session.attemptId);
    setSession((current) =>
      current && current.attemptId === session.attemptId
        ? { ...current, failedToStart: true, attemptId: null, created: null }
        : current
    );
  }, [cancelAttempt, session, unusable]);

  let dialog: ReactNode = null;
  if (session?.dialogOpen && session.before) {
    const words = SIGN_IN_WORDS[session.row.agent];
    dialog = (
      <SignInDialog
        onOpenChange={(open) => {
          if (!open) close(session.row.agent, false);
        }}
        title={message(translate, "machines.signIn.title", {
          agent: agentName(translate, session.row.agent),
          machine: machineName,
        })}
        dismissLabel={message(translate, "machines.signIn.before.close")}
      >
        {offline
          ? (
            <Notice tone="warning" role="status">
              {message(translate, "machines.offline.now")}
            </Notice>
          )
          : null}
        <div className="flex flex-col gap-2">
          <p className="m-0 font-medium">
            {message(translate, "machines.signIn.before.whoTitle")}
          </p>
          <p className="m-0">
            {message(translate, "machines.signIn.before.whoUnknown")}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <p className="m-0 font-medium">
            {message(translate, "machines.signIn.before.whyTitle")}
          </p>
          <p className="m-0">
            {message(translate, "machines.signIn.before.why", words)}
          </p>
          <p className="m-0 text-muted-foreground">
            {message(translate, "machines.signIn.before.onlyYours")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            disabled={offline}
            onClick={() => void start(session.row, session.bindingId)}
          >
            {message(translate, "machines.signIn.before.continue")}
          </Button>
          <Button
            variant="outline"
            onClick={() => close(session.row.agent, false)}
          >
            {message(translate, "machines.signIn.before.cancel")}
          </Button>
        </div>
      </SignInDialog>
    );
  } else if (session?.dialogOpen) {
    const raw = dialogView(facts, Date.now(), session.row.agent);
    const view = session.failedToStart || raw.kind === "unusable"
      ? ({ kind: "failed" } as const)
      : raw;
    const name = agentName(translate, session.row.agent);
    const ended = view.kind === "completed" || view.kind === "failed" ||
      view.kind === "expired" || view.kind === "canceled";
    dialog = (
      <SignInDialog
        onOpenChange={(open) => {
          if (open) return;
          if (ended) close(session.row.agent, true);
          else hide();
        }}
        title={message(translate, "machines.signIn.title", {
          agent: name,
          machine: machineName,
        })}
        dismissLabel={message(
          translate,
          ended ? "machines.signIn.done" : "machines.signIn.dismiss",
        )}
      >
        {offline
          ? (
            <Notice tone="warning" role="status">
              {message(translate, "machines.offline.now")}
            </Notice>
          )
          : null}
        {paidPerUse(session.row)
          ? (
            <p className="m-0">
              {message(translate, "machines.agents.paidPerUse", {
                agent: name,
              })}
            </p>
          )
          : null}
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          {view.kind === "starting"
            ? (
              <p className="m-0">
                {message(translate, "machines.signIn.starting")}
              </p>
            )
            : null}
          {view.kind === "codeAndAddress"
            ? (
              <>
                <p className="m-0">
                  {withNode(
                    message(translate, "machines.signIn.stepOpen", {
                      address: SLOT,
                    }),
                    <InlineLink
                      href={view.address}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {shownAddress(view.address)}
                    </InlineLink>,
                  )}
                </p>
                <p className="m-0">
                  {message(translate, "machines.signIn.stepCode")}
                </p>
                <CopyBlock
                  code={view.code}
                  label={message(translate, "machines.signIn.codeLabel")}
                  translate={translate}
                />
              </>
            )
            : null}
          {view.kind === "addressOnly"
            ? (
              <div className="flex">
                <Button asChild>
                  <a href={view.address} target="_blank" rel="noreferrer">
                    {message(translate, "machines.signIn.openPage")}
                  </a>
                </Button>
              </div>
            )
            : null}
          {view.kind === "onMachine"
            ? (
              <>
                <p className="m-0">
                  {message(
                    translate,
                    view.command
                      ? "machines.signIn.onMachine"
                      : "machines.signIn.onMachineNoCommand",
                  )}
                </p>
                {view.command
                  ? (
                    <CopyBlock
                      code={view.command}
                      label={message(translate, "machines.signIn.commandLabel")}
                      translate={translate}
                    />
                  )
                  : null}
              </>
            )
            : null}
          {view.kind === "codeAndAddress" || view.kind === "addressOnly" ||
              view.kind === "onMachine"
            ? (
              <p className="m-0 text-muted-foreground">
                {message(translate, "machines.signIn.waiting")}
              </p>
            )
            : null}
          {(view.kind === "codeAndAddress" || view.kind === "addressOnly") &&
              view.minutes !== null
            ? (
              <p className="m-0 text-muted-foreground">
                {message(translate, "machines.signIn.expires", {
                  minutes: view.minutes,
                })}
              </p>
            )
            : null}
          {view.kind === "completed"
            ? (
              <p className="m-0 font-medium">
                {message(translate, "machines.signIn.completed")}
              </p>
            )
            : null}
          {view.kind === "failed"
            ? (
              <p className="m-0">
                {message(
                  translate,
                  session.accountNotYours || completionRefusedNotYours
                    ? "machines.signIn.accountNotYours"
                    : "machines.signIn.failed",
                )}
              </p>
            )
            : null}
          {view.kind === "canceled" && supersededByAnother
            ? (
              <p className="m-0">
                {message(translate, "machines.signIn.superseded")}
              </p>
            )
            : null}
          {view.kind === "expired"
            ? (
              <p className="m-0">
                {message(translate, "machines.signIn.expired")}
              </p>
            )
            : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view.kind === "completed"
            ? (
              <Button onClick={() => close(session.row.agent, false)}>
                {message(translate, "machines.signIn.done")}
              </Button>
            )
            : null}
          {view.kind === "failed" || view.kind === "expired" ||
              view.kind === "canceled" && supersededByAnother
            ? (
              <Button
                disabled={offline}
                onClick={() => void start(session.row, session.bindingId)}
              >
                {message(
                  translate,
                  view.kind === "failed"
                    ? "machines.signIn.tryAgain"
                    : "machines.signIn.startAgain",
                )}
              </Button>
            )
            : null}
          {!ended
            ? (
              <Button
                variant="outline"
                onClick={() => close(session.row.agent, true)}
              >
                {message(translate, "machines.signIn.cancel")}
              </Button>
            )
            : null}
        </div>
        {!ended
          ? (
            <p className="m-0 text-muted-foreground">
              {message(translate, "machines.signIn.closeKeepsGoing")}
            </p>
          )
          : null}
      </SignInDialog>
    );
  }

  const hiddenView = session && !session.dialogOpen && !session.before &&
      !session.failedToStart
    ? dialogView(facts, Date.now(), session.row.agent)
    : null;
  const pending: PendingSignIn | null = session && hiddenView &&
      !(facts && attemptEnded(facts.state))
    ? {
      agent: session.row.agent,
      step: message(
        translate,
        PENDING_STEP[hiddenView.kind] ?? "machines.signIn.starting",
      ),
    }
    : null;
  const hiddenEnded = Boolean(
    session && !session.dialogOpen && facts &&
      (facts.state === "failed" || facts.state === "expired"),
  );
  useEffect(() => {
    if (!hiddenEnded) return;
    setSession((current) =>
      current ? { ...current, dialogOpen: true } : current
    );
  }, [hiddenEnded]);

  return {
    signIn: begin,
    dialog,
    pending,
    cancel: () => {
      if (session) close(session.row.agent, true);
    },
    resume: () =>
      setSession((current) =>
        current ? { ...current, dialogOpen: true } : current
      ),
  };
}

function SignInDialog(
  { title, dismissLabel, onOpenChange, children }: {
    title: string;
    dismissLabel: string;
    onOpenChange: (open: boolean) => void;
    children: ReactNode;
  },
) {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        data-testid="agent-sign-in"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">{children}</div>
        <DialogClose asChild>
          <Button
            aria-label={dismissLabel}
            className="absolute top-4 right-4"
            size="icon-sm"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}

function CopyBlock(
  { code, label, translate }: {
    code: string;
    label: string;
    translate: Translator;
  },
) {
  const [copied, setCopied] = useCopiedFlash();
  return (
    <div className="flex flex-col gap-2">
      <CodeBlock
        code={code}
        language="text"
        variant="command"
        aria-label={label}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          onClick={() => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(code);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            })();
          }}
        >
          {message(
            translate,
            copied ? "machines.wizard.copied" : "machines.wizard.copy",
          )}
        </Button>
      </div>
    </div>
  );
}

export function CodingAgentBanner(
  { row, translate, onGoToAccounts, otherAgentReady, signingInStep }: {
    row: AgentRow;
    translate: Translator;
    onGoToAccounts: (() => void) | null;
    signingInStep: string | null;
    otherAgentReady: boolean;
  },
) {
  const name = agentName(translate, row.agent);
  const kind = row.state === "signedOut" ? "signedOut" : "notSignedIn";
  const canSignIn = row.binding !== null || row.componentKey !== null;
  if (signingInStep !== null) {
    return (
      <Notice
        tone="information"
        data-testid="agent-banner"
        title={message(translate, "machines.agents.banner.signingIn.title", {
          agent: name,
        })}
      >
        {signingInStep}
      </Notice>
    );
  }
  return (
    <Notice
      tone="warning"
      data-testid="agent-banner"
      title={message(translate, `machines.agents.banner.${kind}.title`, {
        agent: name,
      })}
      action={canSignIn && onGoToAccounts !== null
        ? (
          <Button variant="outline" onClick={onGoToAccounts}>
            {message(translate, "machines.agents.goToAccounts")}
          </Button>
        )
        : undefined}
    >
      {message(
        translate,
        !canSignIn
          ? "machines.agents.banner.notHeard.body"
          : kind === "notSignedIn" && paidPerUse(row)
          ? "machines.agents.banner.notSignedIn.bodyPerUse"
          : `machines.agents.banner.${kind}.body`,
        { agent: name },
      )}
      {kind === "signedOut" && otherAgentReady
        ? ` ${message(translate, "machines.agents.banner.otherWork")}`
        : ""}
    </Notice>
  );
}
