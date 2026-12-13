import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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

/** A translated sentence with one slot replaced by a node, so word order stays the translator's. */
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

/** An address as it reads: no scheme, no query. The link itself carries the whole address. */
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
  /** Creating the setup or the attempt did not work. */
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
  /** Called when a binding or a sign-in changed what the rows show. */
  onChanged: () => Promise<void> | void;
}): AgentSignIn {
  const { api, organizationId, machineId, machineName, translate, onChanged } =
    options;
  const { offline } = options;
  const scope = useProtectedScope();
  const [session, setSession] = useState<Session | null>(null);
  const settled = useRef<string | null>(null);
  // The sign-in being started: closing the dialog (or starting another) ends it, so a late answer knows nobody is waiting.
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
        // Kept at once: if the attempt cannot be made, Try again must reuse this setup, not make a second.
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
        // The dialog was closed (or another sign-in began) while this one was starting: nobody is waiting for it.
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
      // A sign-in still starting is cancelled when it answers.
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

  // What the attempt has reached decides what happens next.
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
  // A challenge the page cannot show safely ends this attempt: it is cancelled and the dialog says it did not start.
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
      <UI.Dialog
        open
        onOpenChange={(open) => {
          if (!open) close(session.row.agent, false);
        }}
        title={message(translate, "machines.signIn.title", {
          agent: agentName(translate, session.row.agent),
          machine: machineName,
        })}
        dismissLabel={message(translate, "machines.signIn.before.close")}
        data-testid="agent-sign-in"
      >
        <UI.Stack gap="standard">
          {offline
            ? (
              <UI.AlertBanner tone="warning" role="status">
                {message(translate, "machines.offline.now")}
              </UI.AlertBanner>
            )
            : null}
          <UI.Stack gap="compact">
            <UI.Text variant="strong">
              {message(translate, "machines.signIn.before.whoTitle")}
            </UI.Text>
            <UI.Text>
              {message(translate, "machines.signIn.before.whoUnknown")}
            </UI.Text>
          </UI.Stack>
          <UI.Stack gap="compact">
            <UI.Text variant="strong">
              {message(translate, "machines.signIn.before.whyTitle")}
            </UI.Text>
            <UI.Text>
              {message(translate, "machines.signIn.before.why", words)}
            </UI.Text>
            <UI.Text variant="muted">
              {message(translate, "machines.signIn.before.onlyYours")}
            </UI.Text>
          </UI.Stack>
          <UI.Inline gap="compact">
            <UI.Button
              variant="primary"
              disabled={offline}
              onClick={() => void start(session.row, session.bindingId)}
            >
              {message(translate, "machines.signIn.before.continue")}
            </UI.Button>
            <UI.Button
              variant="secondary"
              onClick={() => close(session.row.agent, false)}
            >
              {message(translate, "machines.signIn.before.cancel")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      </UI.Dialog>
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
      <UI.Dialog
        open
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
        data-testid="agent-sign-in"
      >
        <UI.Stack gap="standard">
          {offline
            ? (
              <UI.AlertBanner tone="warning" role="status">
                {message(translate, "machines.offline.now")}
              </UI.AlertBanner>
            )
            : null}
          {paidPerUse(session.row)
            ? (
              <UI.Text>
                {message(translate, "machines.agents.paidPerUse", {
                  agent: name,
                })}
              </UI.Text>
            )
            : null}
          <div role="status" aria-live="polite">
            <UI.Stack gap="compact">
              {view.kind === "starting"
                ? (
                  <UI.Text>
                    {message(translate, "machines.signIn.starting")}
                  </UI.Text>
                )
                : null}
              {view.kind === "codeAndAddress"
                ? (
                  <>
                    <UI.Text>
                      {withNode(
                        message(translate, "machines.signIn.stepOpen", {
                          address: SLOT,
                        }),
                        <UI.Link
                          href={view.address}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {shownAddress(view.address)}
                        </UI.Link>,
                      )}
                    </UI.Text>
                    <UI.Text>
                      {message(translate, "machines.signIn.stepCode")}
                    </UI.Text>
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
                  <UI.Link
                    href={view.address}
                    target="_blank"
                    rel="noreferrer"
                    variant="primaryButton"
                  >
                    {message(translate, "machines.signIn.openPage")}
                  </UI.Link>
                )
                : null}
              {view.kind === "onMachine"
                ? (
                  <>
                    <UI.Text>
                      {message(
                        translate,
                        view.command
                          ? "machines.signIn.onMachine"
                          : "machines.signIn.onMachineNoCommand",
                      )}
                    </UI.Text>
                    {view.command
                      ? (
                        <CopyBlock
                          code={view.command}
                          label={message(
                            translate,
                            "machines.signIn.commandLabel",
                          )}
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
                  <UI.Text variant="muted">
                    {message(translate, "machines.signIn.waiting")}
                  </UI.Text>
                )
                : null}
              {(view.kind === "codeAndAddress" ||
                  view.kind === "addressOnly") &&
                  view.minutes !== null
                ? (
                  <UI.Text variant="muted">
                    {message(translate, "machines.signIn.expires", {
                      minutes: view.minutes,
                    })}
                  </UI.Text>
                )
                : null}
              {view.kind === "completed"
                ? (
                  <UI.Text variant="strong">
                    {message(translate, "machines.signIn.completed")}
                  </UI.Text>
                )
                : null}
              {view.kind === "failed"
                ? (
                  <UI.Text>
                    {message(
                      translate,
                      session.accountNotYours || completionRefusedNotYours
                        ? "machines.signIn.accountNotYours"
                        : "machines.signIn.failed",
                    )}
                  </UI.Text>
                )
                : null}
              {view.kind === "canceled" && supersededByAnother
                ? (
                  <UI.Text>
                    {message(translate, "machines.signIn.superseded")}
                  </UI.Text>
                )
                : null}
              {view.kind === "expired"
                ? (
                  <UI.Text>
                    {message(translate, "machines.signIn.expired")}
                  </UI.Text>
                )
                : null}
            </UI.Stack>
          </div>
          <UI.Inline gap="compact">
            {view.kind === "completed"
              ? (
                <UI.Button
                  variant="primary"
                  onClick={() => close(session.row.agent, false)}
                >
                  {message(translate, "machines.signIn.done")}
                </UI.Button>
              )
              : null}
            {view.kind === "failed" || view.kind === "expired" ||
                view.kind === "canceled" && supersededByAnother
              ? (
                <UI.Button
                  variant="primary"
                  disabled={offline}
                  onClick={() => void start(session.row, session.bindingId)}
                >
                  {message(
                    translate,
                    view.kind === "failed"
                      ? "machines.signIn.tryAgain"
                      : "machines.signIn.startAgain",
                  )}
                </UI.Button>
              )
              : null}
            {!ended
              ? (
                <UI.Button
                  variant="secondary"
                  onClick={() => close(session.row.agent, true)}
                >
                  {message(translate, "machines.signIn.cancel")}
                </UI.Button>
              )
              : null}
          </UI.Inline>
          {!ended
            ? (
              <UI.Text variant="muted">
                {message(translate, "machines.signIn.closeKeepsGoing")}
              </UI.Text>
            )
            : null}
        </UI.Stack>
      </UI.Dialog>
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

/** A value to copy, with its one Copy button under it. */
function CopyBlock(
  { code, label, translate }: {
    code: string;
    label: string;
    translate: Translator;
  },
) {
  const [copied, setCopied] = useCopiedFlash();
  return (
    <UI.Stack gap="compact">
      <UI.CodeBlock
        code={code}
        language="text"
        variant="command"
        aria-label={label}
      />
      <UI.Inline gap="compact">
        <UI.Button
          variant="secondary"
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
        </UI.Button>
      </UI.Inline>
    </UI.Stack>
  );
}

export function CodingAgentBanner(
  { row, translate, onGoToAccounts, otherAgentReady, signingInStep }: {
    row: AgentRow;
    translate: Translator;
    onGoToAccounts: (() => void) | null;
    signingInStep: string | null;
    /** Another coding agent on the machine is Ready: only then does the banner say other work continues. */
    otherAgentReady: boolean;
  },
) {
  const name = agentName(translate, row.agent);
  const kind = row.state === "signedOut" ? "signedOut" : "notSignedIn";
  const canSignIn = row.binding !== null || row.componentKey !== null;
  if (signingInStep !== null) {
    return (
      <UI.AlertBanner tone="information" data-testid="agent-banner">
        <UI.Stack gap="compact">
          <UI.Text variant="strong">
            {message(translate, "machines.agents.banner.signingIn.title", {
              agent: name,
            })}
          </UI.Text>
          <UI.Text>{signingInStep}</UI.Text>
        </UI.Stack>
      </UI.AlertBanner>
    );
  }
  return (
    <UI.AlertBanner
      tone="warning"
      data-testid="agent-banner"
      action={canSignIn && onGoToAccounts !== null
        ? (
          <UI.Button variant="secondary" onClick={onGoToAccounts}>
            {message(translate, "machines.agents.goToAccounts")}
          </UI.Button>
        )
        : undefined}
    >
      <UI.Stack gap="compact">
        <UI.Text variant="strong">
          {message(translate, `machines.agents.banner.${kind}.title`, {
            agent: name,
          })}
        </UI.Text>
        <UI.Text>
          {message(
            translate,
            // An agent Bakery has not heard from cannot be signed in yet: the banner says when it can.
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
        </UI.Text>
      </UI.Stack>
    </UI.AlertBanner>
  );
}
