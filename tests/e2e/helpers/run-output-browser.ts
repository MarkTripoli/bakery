import { runCommand } from "../../../scripts/ci/run-command.ts";
import { assertEquals } from "@std/assert";

export async function assertRunOutputState(options: {
  baseUrl: string;
  organizationId: string;
  taskId: string;
  sessionCookie: string;
  state: string;
  evidenceDir: string;
}): Promise<void> {
  const result = await runCommand("node", [
    "apps/web/tests/helpers/run-output-parity-browser.mjs",
  ], {
    input: new TextEncoder().encode(JSON.stringify({
      baseUrl: options.baseUrl,
      fixtureIds: {
        organizationId: options.organizationId,
        taskId: options.taskId,
      },
      sessionCookie: options.sessionCookie,
      state: options.state,
      evidenceDir: options.evidenceDir,
    })),
  });
  assertEquals(
    result.code,
    0,
    `Production run state failed (${options.state}): ${result.stderr}`,
  );
  console.log(`PRODUCTION_RUN_STATE=${options.state}:passed`);
}
