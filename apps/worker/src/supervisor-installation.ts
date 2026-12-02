import { installationOf } from "./config.ts";
import type { SupervisorState } from "./supervisor-state.ts";

export const AGENT_INSTALL_SETTLE_MS = 5_000;

export async function awaitAgentInstallationChange(
  state: SupervisorState,
  claimIdleWorker: () => Promise<boolean>,
): Promise<boolean> {
  const started = state.config.agentInstallation;
  if (!started) return false;
  let previous = started.found;
  while (!state.stopping && !state.draining) {
    await state.sleep(
      AGENT_INSTALL_SETTLE_MS,
      state.lifecycleController.signal,
    );
    const current = installationOf(started.searchPath, started.programs);
    const settled = current !== started.found && current === previous;
    previous = current;
    if (settled && await claimIdleWorker()) return true;
  }
  return false;
}
