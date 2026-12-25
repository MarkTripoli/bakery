import {
  type ClaudeLoginRenewer,
  type ClaudeLoginState,
  ensureClaudeLoginFresh,
} from "./claude-login-renewal.ts";
import type { AccountHomes } from "./model-key.ts";

export const CLAUDE_LOGIN_STALE_REASON =
  "The Claude login on this machine expires too soon to start a step. Renew it or sign Claude in again.";
export const CLAUDE_LOGIN_REFUSED_REASON =
  "This machine's Claude login cannot be renewed. Sign Claude in on this machine.";
export const CLAUDE_LOGIN_SHORT_REASON =
  "The renewed Claude login lasts less than the longest step on this machine.";

export type ClaudeLoginHold = () => Promise<string | undefined>;

export function claudeLoginHold(
  options: Readonly<{
    accountHomes?: AccountHomes | undefined;
    authSourceDir: string;
    timeLimitMs: number;
    renewer?: ClaudeLoginRenewer | undefined;
    onRefused?: (() => void) | undefined;
  }>,
): ClaudeLoginHold {
  const renewing = new Set<string>();
  const reported = new Set<string>();

  function renewInBackground(folder: string): void {
    const { renewer, timeLimitMs } = options;
    if (renewer === undefined || renewing.has(folder)) return;
    renewing.add(folder);
    void ensureClaudeLoginFresh(folder, {
      timeLimitMs,
      signal: new AbortController().signal,
      renewer,
    }).finally(() => renewing.delete(folder));
  }

  async function inspect(folder: string): Promise<ClaudeLoginState> {
    const state = await ensureClaudeLoginFresh(folder, {
      timeLimitMs: options.timeLimitMs,
      signal: new AbortController().signal,
    });
    if (state === "stale") renewInBackground(folder);
    if (state !== "refused") {
      reported.delete(folder);
    } else if (!reported.has(folder)) {
      reported.add(folder);
      options.onRefused?.();
    }
    return state;
  }

  return async () => {
    const folders = options.accountHomes?.() ?? [options.authSourceDir];
    const states = await Promise.all(folders.map(inspect));
    if (states.includes("stale")) return CLAUDE_LOGIN_STALE_REASON;
    if (states.includes("short")) return CLAUDE_LOGIN_SHORT_REASON;
    return states.includes("refused") && !states.includes("fresh")
      ? CLAUDE_LOGIN_REFUSED_REASON
      : undefined;
  };
}
