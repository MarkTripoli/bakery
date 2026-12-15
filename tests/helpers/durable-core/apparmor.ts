import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const SCRIPT = new URL("../../../scripts/stack-apparmor.sh", import.meta.url)
  .pathname;

export async function apparmorComposeFiles(
  environment: Record<string, string>,
): Promise<string[]> {
  const options = { env: environment, encoding: "utf8" as const };
  try {
    await run(SCRIPT, ["require"], options);
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? "";
    throw new Error(`DURABLE_CORE_APPARMOR_UNAVAILABLE:\n${stderr}`, {
      cause: error,
    });
  }
  const { stdout } = await run(SCRIPT, ["files"], options);
  return stdout.split("\n").filter((line) => line !== "").flatMap((
    overlay,
  ) => ["-f", overlay]);
}
