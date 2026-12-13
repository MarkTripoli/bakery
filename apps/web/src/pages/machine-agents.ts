import {
  type AgentSignInState,
  type AgentSupportState,
  type CodingAgentKey,
  isCodingAgentKey,
} from "@bakery/contracts/coding-agents";
import type { RouteBilling } from "./machine-models.ts";
import type { CodingAgent, MachineBadge } from "./machine-state.ts";

/**
 * The machine page's Coding agents section (#70 C2b), as pure functions: which
 * agent a binding or a reported component belongs to, the one state a row shows,
 * and what the sign-in dialog shows for what the server has returned so far.
 * Words such as "binding", "provider" and "billing route" never reach the screen:
 * a row says whether the agent is signed in and which subscription it uses.
 */

export type AgentState = "ready" | "signedOut" | "notChecked" | "notSignedIn";

/** What the page needs of one provider binding. */
export type BindingFacts = Readonly<{
  id: string;
  componentKey: string;
  provider: string;
  billingRoute: string;
  enabled: boolean;
  lastCheckedAt?: string | null;
  modelProviderAccountId?: string | null;
  /** Present when the server has recorded a problem with this sign-in. */
  safeProblem?: unknown;
}>;

export type ComponentFacts = Readonly<{
  componentKey: string;
  paymentMethods: readonly RouteBilling[];
  agentKey?: string | null;
  actualVersion?: string;
  availableVersion?: string | null;
  signIn?: AgentSignInState | null;
  support?: AgentSupportState | null;
  supportedRange?: string | null;
  installOwner?: string | null;
  observedAt?: string;
}>;

export type AgentDetection = Readonly<{
  version: string | null;
  latest: string | null;
  supported: boolean;
  minimumVersion: string | null;
  signInUnknown: boolean;
  agentKey: string;
  updateKey: string;
  external: boolean;
  observedAt: string;
}>;

const AGENT_OF_DETECTED_KEY: Readonly<Record<CodingAgentKey, CodingAgent>> = {
  claude_code: "claude",
  codex: "codex",
  pi: "pi",
};

const UNREADABLE_VERSION = "unknown";

function newSignInRoute(component: ComponentFacts): RouteBilling | undefined {
  return component.paymentMethods.includes("subscription")
    ? "subscription"
    : component.paymentMethods[0];
}

const AGENT_WORDS: Readonly<Record<CodingAgent, readonly string[]>> = {
  claude: ["claude", "anthropic"],
  codex: ["codex", "openai"],
  pi: ["pi"],
};
const AGENT_ORDER: readonly CodingAgent[] = ["claude", "codex", "pi"];

/**
 * The agent a component key or provider name stands for, by its words: `claude`,
 * `harness.claude-code`, `anthropic` are Claude Code; `pi` only as a whole word
 * (`pi-harness`, never `piano`).
 */
export function agentOfKey(text: string): CodingAgent | null {
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const agent of AGENT_ORDER) {
    if (words.some((word) => AGENT_WORDS[agent].includes(word))) return agent;
  }
  return null;
}

export function agentOfBinding(
  binding: Pick<BindingFacts, "componentKey" | "provider">,
): CodingAgent | null {
  return agentOfKey(binding.componentKey) ?? agentOfKey(binding.provider);
}

/** What the person sees for one binding: signed in, signed out, not yet checked, or nothing set up. */
export function signedInAgentsOf(
  bindings: readonly BindingFacts[],
): readonly CodingAgent[] {
  const agents = bindings.flatMap((binding) => {
    const agent = agentState(binding) === "ready"
      ? agentOfBinding(binding)
      : null;
    return agent === null ? [] : [agent];
  });
  return AGENT_ORDER.filter((agent) => agents.includes(agent));
}

export function agentState(binding: BindingFacts | null): AgentState {
  if (binding === null || !binding.enabled) return "notSignedIn";
  if (binding.safeProblem !== null && binding.safeProblem !== undefined) {
    return "signedOut";
  }
  return binding.lastCheckedAt ? "ready" : "notChecked";
}

export type AgentRow = Readonly<{
  agent: CodingAgent;
  binding: BindingFacts | null;
  state: AgentState;
  componentKey: string | null;
  billingRoute: RouteBilling | undefined;
  detected: AgentDetection | null;
}>;

function checkedSince(binding: BindingFacts | null, since: string): boolean {
  return Boolean(
    binding?.enabled && binding.lastCheckedAt &&
      Date.parse(binding.lastCheckedAt) >= Date.parse(since),
  );
}

function detectedState(
  binding: BindingFacts | null,
  component: ComponentFacts,
  modelCheckFailed: boolean,
): AgentState {
  if (agentState(binding) === "signedOut") return "signedOut";
  if (checkedSince(binding, component.observedAt ?? "")) return "ready";
  const needsSignIn = binding?.enabled && binding.lastCheckedAt
    ? "signedOut"
    : "notSignedIn";
  if (component.signIn === "signed_out") return needsSignIn;
  return component.signIn !== "signed_in" && modelCheckFailed
    ? needsSignIn
    : "ready";
}

function detectionOf(
  component: ComponentFacts,
  binding: BindingFacts | null,
): AgentDetection {
  const version = component.actualVersion === UNREADABLE_VERSION
    ? null
    : component.actualVersion ?? null;
  const latest = component.availableVersion || null;
  return {
    version,
    latest: latest === version ? null : latest,
    supported: component.support !== "unsupported",
    minimumVersion: component.supportedRange?.replace(/^>=\s*/, "") ?? null,
    signInUnknown: component.signIn === "unknown" &&
      !(binding?.enabled && binding.lastCheckedAt),
    agentKey: component.agentKey ?? "",
    updateKey: component.componentKey,
    external: component.installOwner === "external",
    observedAt: component.observedAt ?? "",
  };
}

export function agentRows(
  advertised: readonly CodingAgent[],
  bindings: readonly BindingFacts[],
  components: readonly ComponentFacts[],
  failedModelAgents: ReadonlySet<CodingAgent> = new Set(),
  inventoryReported = false,
): AgentRow[] {
  const detected = new Map(
    components.flatMap((component) =>
      component.agentKey && isCodingAgentKey(component.agentKey)
        ? [[AGENT_OF_DETECTED_KEY[component.agentKey], component] as const]
        : []
    ),
  );
  const named = new Set([
    ...bindings.map((binding) => agentOfBinding(binding)),
    ...components.map((component) => agentOfKey(component.componentKey)),
  ]);
  const agents: CodingAgent[] = [
    ...advertised,
    ...AGENT_ORDER.filter((agent) =>
      named.has(agent) && !advertised.includes(agent)
    ),
  ];
  const installed = inventoryReported || detected.size > 0
    ? agents.filter((agent) => detected.has(agent))
    : agents;
  return installed.map((agent) => {
    const own = bindings.filter((binding) => agentOfBinding(binding) === agent);
    const binding = own.find((entry) => entry.enabled) ?? own[0] ?? null;
    const component = components.find((entry) =>
      agentOfKey(entry.componentKey) === agent &&
      newSignInRoute(entry) !== undefined
    );
    const report = detected.get(agent);
    return {
      agent,
      binding,
      state: report
        ? detectedState(binding, report, failedModelAgents.has(agent))
        : agentState(binding),
      componentKey: binding?.componentKey ?? component?.componentKey ?? null,
      billingRoute: component && newSignInRoute(component),
      detected: report ? detectionOf(report, binding) : null,
    };
  });
}

export function failedModelCheckAgents(
  failedCheckIds: unknown,
): ReadonlySet<CodingAgent> {
  const ids = Array.isArray(failedCheckIds) ? failedCheckIds : [];
  return new Set(ids.flatMap((id) => {
    const agent = typeof id === "string"
      ? /^capability:model:(claude|codex|pi)$/.exec(id)?.[1]
      : undefined;
    return agent ? [agent as CodingAgent] : [];
  }));
}

export function paidPerUse(row: AgentRow): boolean {
  return row.agent === "pi" &&
    (row.binding?.billingRoute ?? row.billingRoute) === "api_metered";
}

/** The name a provider binding is made under for an agent the person signs in. */
export const PROVIDER_OF_AGENT: Readonly<Record<CodingAgent, string>> = {
  claude: "anthropic",
  codex: "openai",
  pi: "pi",
};

export const SIGN_IN_WORDS: Readonly<
  Record<CodingAgent, Readonly<{ provider: string; family: string }>>
> = {
  claude: { provider: "Anthropic", family: "Claude" },
  codex: { provider: "OpenAI", family: "ChatGPT" },
  pi: { provider: "Pi", family: "Pi" },
};

/** The first row that needs the person: signed out before not signed in, in the machine's own order. */
export function agentNeedingSignIn(rows: readonly AgentRow[]): AgentRow | null {
  return rows.find((row) => row.state === "signedOut") ??
    rows.find((row) => row.state === "notSignedIn") ?? null;
}

/**
 * One problem, one banner: when the only checks that failed are the model
 * checks of an agent that is signed out or not signed in, that agent's own
 * banner (with Sign in) says it, instead of the generic failed-checks banner;
 * the checks still list in Checks. If any other check failed too, or the model
 * check is of an agent that is signed in, this is null and the generic banner
 * wins. A model check that names no agent is the sign-in of whichever agent
 * needs one.
 */
export function agentOfFailedChecks(
  failedCheckIds: readonly unknown[],
  rows: readonly AgentRow[],
): AgentRow | null {
  if (failedCheckIds.length === 0) return null;
  const needing = (row: AgentRow | undefined) =>
    row !== undefined &&
    (row.state === "signedOut" || row.state === "notSignedIn");
  const named: AgentRow[] = [];
  for (const id of failedCheckIds) {
    // Ids are strings by contract; anything else is broken data, not an agent's sign-in.
    if (typeof id !== "string") return null;
    const parts = id.split(":");
    if (
      parts.length === 2 && parts[0] === "capability" && parts[1] === "model"
    ) {
      continue;
    }
    if (
      parts.length === 3 && parts[0] === "capability" && parts[1] === "model"
    ) {
      const row = rows.find((entry) => entry.agent === parts[2]);
      if (!needing(row)) return null;
      named.push(row!);
      continue;
    }
    return null;
  }
  return named[0] ?? agentNeedingSignIn(rows);
}

/**
 * The badge in the machine page's header. A machine that would read Ready (or
 * Checking) reads Needs attention while an agent on it is signed out or not
 * signed in; every more specific reading (Retired, Offline, Not responding,
 * Paused, Finishing up, or the server's own Needs attention) is left as it is.
 * `known` is false until the agents' own data has loaded, so a page still
 * loading never claims an agent is missing its sign-in.
 */
export function pageBadge(
  badge: MachineBadge,
  rows: readonly AgentRow[],
  known: boolean,
): MachineBadge {
  if (!known) return badge;
  if (badge !== "ready" && badge !== "checking") return badge;
  return agentNeedingSignIn(rows) === null ? badge : "needsAttention";
}

// --- the sign-in dialog -----------------------------------------------------

export type AttemptFacts = Readonly<{
  flow?: string | null;
  state: string;
  challenge?: unknown;
  /** Local-login instructions for a terminal-only agent, when the server gives them. */
  instructions?: string | null;
  expiresAt?: string | null;
}>;

export type DialogView =
  | Readonly<{ kind: "starting" }>
  | Readonly<
    {
      kind: "codeAndAddress";
      address: string;
      code: string;
      minutes: number | null;
    }
  >
  | Readonly<{ kind: "addressOnly"; address: string; minutes: number | null }>
  | Readonly<{ kind: "onMachine"; command: string | null }>
  | Readonly<{ kind: "completed" }>
  /** The machine asked for a sign-in the page cannot show safely: it is treated as one that did not start. */
  | Readonly<{ kind: "unusable" }>
  | Readonly<{ kind: "failed" }>
  | Readonly<{ kind: "expired" }>
  | Readonly<{ kind: "canceled" }>;

const ADDRESS_KEYS = [
  "verificationUri",
  "verification_uri",
  "verificationUrl",
  "verification_url",
  "url",
  "uri",
  "link",
];
const CODE_KEYS = ["userCode", "user_code", "code"];

/**
 * The hosts a sign-in page may be on, per agent. An agent's own domains count
 * with their subdomains and any path. A host of another service that also holds
 * other people's content (a code host, a general account page) counts only as
 * the one host and the one path its sign-in uses: `github.com` carries the
 * device sign-in at `/login/device`, not a link to anyone's repository. The
 * machine names the address and the person is told to type a code on it, so the
 * page only links to a page the agent's own sign-in uses. Pi signs in to
 * several providers, so it may use any of theirs (an assumption: the worker's
 * contract does not name them).
 */
type SignInPage = Readonly<{
  host: string;
  /** The page itself, or anything under it: `/login/device` and `/login/device/x`, never `/login/devices`. */
  path: string;
}>;
type SignInHosts = Readonly<{
  /** The domain itself and any subdomain of it, at any path. */
  domains: readonly string[];
  /** Exactly this host, and only under this path. */
  pages: readonly SignInPage[];
}>;
const CLAUDE_DOMAINS = ["claude.ai", "claude.com", "anthropic.com"] as const;
const CODEX_DOMAINS = ["openai.com", "chatgpt.com"] as const;
export const SIGN_IN_HOSTS: Readonly<Record<CodingAgent, SignInHosts>> = {
  claude: { domains: CLAUDE_DOMAINS, pages: [] },
  codex: { domains: CODEX_DOMAINS, pages: [] },
  pi: {
    domains: [...CLAUDE_DOMAINS, ...CODEX_DOMAINS],
    pages: [
      { host: "github.com", path: "/login/device" },
      { host: "accounts.google.com", path: "/o/oauth2" },
    ],
  },
};

function signInAddress(value: unknown, agent: CodingAgent): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) {
    return null;
  }
  try {
    const url = new URL(value);
    // Only a plain https address with no login and no odd port, on one of the agent's own hosts: it opens in a new tab.
    if (
      url.protocol !== "https:" || url.username !== "" || url.password !== "" ||
      url.port !== ""
    ) return null;
    const host = url.hostname;
    const allowed = SIGN_IN_HOSTS[agent];
    // The path is the parsed one: dot segments are already resolved, and an
    // encoded slash stays encoded, so it cannot climb out of the prefix.
    const path = url.pathname;
    return allowed.pages.some((page) =>
        host === page.host &&
        (path === page.path || path.startsWith(`${page.path}/`))
      ) ||
        allowed.domains.some((domain) =>
          host === domain || host.endsWith(`.${domain}`)
        )
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** The address and the code in a challenge, each only if it is plainly one; `codeRejected` when a code was given but is not. */
export function parseChallenge(
  challenge: unknown,
  agent: CodingAgent,
): { address: string | null; code: string | null; codeRejected: boolean } {
  if (typeof challenge === "string") {
    return {
      address: signInAddress(challenge, agent),
      code: null,
      codeRejected: false,
    };
  }
  if (typeof challenge !== "object" || challenge === null) {
    return { address: null, code: null, codeRejected: false };
  }
  const record = challenge as Record<string, unknown>;
  let address: string | null = null;
  for (const key of ADDRESS_KEYS) {
    address = signInAddress(record[key], agent);
    if (address !== null) break;
  }
  let code: string | null = null;
  let given = false;
  for (const key of CODE_KEYS) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    given = true;
    if (typeof value === "string" && /^[A-Za-z0-9-]{3,64}$/.test(value)) {
      code = value;
      break;
    }
  }
  return { address, code, codeRejected: given && code === null };
}

/** The program an agent is signed in with on the machine: the first word of the one command shown for it. */
const AGENT_PROGRAM: Readonly<Record<CodingAgent, string>> = {
  claude: "claude",
  codex: "codex",
  pi: "pi",
};

/**
 * The one line to type on the machine, only if it is plainly one: a single
 * line of ordinary characters, so that copying it can never paste a second
 * command, and one that starts with the agent's own program, so the page never
 * offers to run something else. Anything else is not shown.
 */
export function safeCommand(
  text: string | null | undefined,
  agent: CodingAgent,
): string | null {
  const line = text?.trim() ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._/=:@+,-]{0,199}$/.test(line)) return null;
  return line.split(" ")[0] === AGENT_PROGRAM[agent] ? line : null;
}

/** Whole minutes left, at least one, or null when there is no usable expiry. */
export function minutesLeft(
  expiresAt: string | null | undefined,
  now: number,
): number | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at) || at <= now) return null;
  return Math.max(1, Math.round((at - now) / 60_000));
}

/**
 * What the dialog shows, from what the server has returned: nothing is shown that
 * the server did not give (no address, no code, no command) beyond the plain
 * sentence for the state.
 */
export function dialogView(
  attempt: AttemptFacts | null,
  now: number,
  agent: CodingAgent,
): DialogView {
  if (attempt === null) return { kind: "starting" };
  switch (attempt.state) {
    case "completed":
      return { kind: "completed" };
    case "failed":
      return { kind: "failed" };
    case "expired":
      return { kind: "expired" };
    case "canceled":
      return { kind: "canceled" };
    case "terminal":
      return {
        kind: "onMachine",
        command: safeCommand(attempt.instructions, agent),
      };
    default:
      break;
  }
  if (attempt.flow === "terminal") {
    return {
      kind: "onMachine",
      command: safeCommand(attempt.instructions, agent),
    };
  }
  const minutes = minutesLeft(attempt.expiresAt, now);
  const { address, code, codeRejected } = parseChallenge(
    attempt.challenge,
    agent,
  );
  // Once the machine says the person is needed, a page or a code that cannot be shown safely means the sign-in cannot go on.
  if (
    codeRejected || (attempt.state === "challenge_issued" && address === null)
  ) return { kind: "unusable" };
  if (address !== null && code !== null) {
    return { kind: "codeAndAddress", address, code, minutes };
  }
  if (address !== null) return { kind: "addressOnly", address, minutes };
  return { kind: "starting" };
}

/** Whether the attempt has reached an end: the polling stops there. */
export function attemptEnded(state: string): boolean {
  return state === "completed" || state === "failed" || state === "expired" ||
    state === "canceled";
}
