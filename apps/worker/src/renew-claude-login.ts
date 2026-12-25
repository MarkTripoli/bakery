import process from "node:process";
import {
  type ClaudeLoginRenewer,
  type ClaudeLoginState,
  ensureClaudeLoginFresh,
} from "./claude-login-renewal.ts";
import { claudeCliRenewer } from "./claude-login-renewer.ts";
import { FREEFORM_MAX_TIMEOUT_MS } from "./harness-freeform.ts";

const EXIT_FRESH = 0;
const EXIT_SIGN_IN_NEEDED = 3;
const EXIT_USAGE = 64;
const EXIT_TRY_LATER = 75;

type Outcome = Readonly<{ exitCode: number; event: string }>;

const OUTCOMES: Readonly<Record<ClaudeLoginState, Outcome>> = {
  fresh: { exitCode: EXIT_FRESH, event: "claude_login_fresh" },
  refused: { exitCode: EXIT_SIGN_IN_NEEDED, event: "claude_login_refused" },
  absent: { exitCode: EXIT_SIGN_IN_NEEDED, event: "claude_login_missing" },
  stale: { exitCode: EXIT_TRY_LATER, event: "claude_login_stale" },
  unreachable: {
    exitCode: EXIT_TRY_LATER,
    event: "claude_login_service_unreachable",
  },
  short: { exitCode: EXIT_TRY_LATER, event: "claude_login_too_short" },
};

const USAGE: Outcome = {
  exitCode: EXIT_USAGE,
  event: "usage: renew-claude-login <folder> [--step-minutes <minutes>]",
};

function stepTimeLimitMs(options: readonly string[]): number | undefined {
  if (options.length === 0) return FREEFORM_MAX_TIMEOUT_MS;
  const [name, value] = options;
  const minutes = Number(value);
  return options.length === 2 && name === "--step-minutes" &&
      Number.isSafeInteger(minutes) && minutes > 0
    ? Math.max(FREEFORM_MAX_TIMEOUT_MS, minutes * 60_000)
    : undefined;
}

export async function renewClaudeLogin(
  argv: readonly string[],
  renewer: ClaudeLoginRenewer,
): Promise<Outcome> {
  const [folder, ...options] = argv;
  const timeLimitMs = stepTimeLimitMs(options);
  if (
    folder === undefined || folder.startsWith("--") || timeLimitMs === undefined
  ) return USAGE;
  const state = await ensureClaudeLoginFresh(folder, {
    timeLimitMs,
    signal: new AbortController().signal,
    renewer,
  });
  return OUTCOMES[state];
}

if (import.meta.main) {
  const executable =
    process.env.BAKERY_CLAUDE_HARNESS_EXECUTABLE?.trim() || "claude";
  const { exitCode, event } = await renewClaudeLogin(
    process.argv.slice(2),
    claudeCliRenewer(executable),
  );
  process.stdout.write(
    `${JSON.stringify({ component: "renew-claude-login", event })}\n`,
  );
  process.exitCode = exitCode;
}
