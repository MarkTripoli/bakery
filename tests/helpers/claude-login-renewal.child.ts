import { ensureClaudeLoginFresh } from "../../apps/worker/src/claude-login-renewal.ts";
import { claudeCliRenewer } from "../../apps/worker/src/claude-login-renewer.ts";

const [folder, executable, mode] = process.argv.slice(2) as [
  string,
  string,
  "renew" | "hang-before-renewal" | "hang-after-renewal",
];
const renew = claudeCliRenewer(executable);

const state = await ensureClaudeLoginFresh(folder, {
  timeLimitMs: 60_000,
  signal: new AbortController().signal,
  renewer: async (renewal) => {
    if (mode === "renew") return await renew(renewal);
    if (mode === "hang-after-renewal") await renew(renewal);
    process.stdout.write("held\n");
    await new Promise<never>(() => {
      setInterval(() => undefined, 1_000);
    });
  },
});
process.stdout.write(`${state}\n`);
