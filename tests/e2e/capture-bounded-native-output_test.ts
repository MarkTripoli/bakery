import { Buffer } from "node:buffer";
import { spawnChild } from "../../scripts/ci/run-command.ts";
import { readFile, rm } from "node:fs/promises";
import { makeTempFile } from "../helpers/temp.ts";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { nativeOutputChildFailureMessage } from "./helpers/native-output-child-diagnostics.ts";
import { nodeTestArgs } from "../helpers/node-child.ts";

const CHILD_TIMEOUT_MS = 180_000;
const CHILD_KILL_GRACE_MS = 5_000;
type ChildTimer = number | NodeJS.Timeout;

async function readBytes(
  stream: AsyncIterable<Uint8Array> | null,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream ?? []) chunks.push(chunk);
  return Buffer.concat(chunks);
}

type BoundedOutput = Readonly<{
  success: boolean;
  code: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}>;

async function runBounded(
  command: string,
  args: readonly string[],
): Promise<{ output: BoundedOutput; timedOut: boolean }> {
  const child = spawnChild(command, args);
  let killTimer: ChildTimer | undefined;
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, CHILD_KILL_GRACE_MS);
  }, CHILD_TIMEOUT_MS);
  try {
    const [status, stdout, stderr] = await Promise.all([
      child.status,
      readBytes(child.stdout),
      readBytes(child.stderr),
    ]);
    return {
      output: { success: status.success, code: status.code, stdout, stderr },
      timedOut,
    };
  } finally {
    clearTimeout(timeoutTimer);
    clearTimeout(killTimer);
  }
}

test("real worker main captures bounded native output through API and PostgreSQL", async () => {
  const retainedReport = process.env["BAKERY_NATIVE_OUTPUT_REPORT"]?.trim();
  const reportPath = retainedReport || await makeTempFile({
    prefix: "bakery-native-output-report-",
    suffix: ".json",
  });
  const childPath = new URL(
    "./capture-bounded-native-output.child.ts",
    import.meta.url,
  ).pathname;
  const dockerHost = process.env["DOCKER_HOST"]?.trim();
  if (!dockerHost) throw new Error("DOCKER_HOST_REQUIRED");
  try {
    const { output: result, timedOut } = await runBounded(
      "systemd-run",
      [
        "--user",
        "--scope",
        "--quiet",
        "--property=Delegate=yes",
        `--setenv=DOCKER_HOST=${dockerHost}`,
        `--setenv=BAKERY_NATIVE_OUTPUT_REPORT=${reportPath}`,
        process.execPath,
        ...nodeTestArgs(childPath),
      ],
    );
    if (!result.success) {
      throw new Error(
        nativeOutputChildFailureMessage(result.code, result, timedOut),
      );
    }
    const report = JSON.parse(await readFile(reportPath, "utf8")) as Record<
      string,
      unknown
    >;
    assertEquals(report.tcpReadiness, true);
    assertEquals(report.ownerSqlAuth, true);
    assertEquals(report.appSqlAuth, true);
    assertEquals(report.badSqlAuthRejected, true);
    assertEquals(report.workerMain, true);
    assertEquals(report.nativeExecutor, true);
    assertEquals(report.productionRoutes, true);
    assertEquals(report.postgresPersistence, true);
    assertEquals(report.cleanupPassed, true);
    assertEquals(report.capture, "complete");
    assertEquals(report.reason, "clean-end");
    assertEquals(
      (report.cancellation as Record<string, unknown>).apiCleanup,
      true,
    );
    const inspection = report.inspection as Record<string, unknown>;
    assertEquals(inspection.inspectionByteIdentity, true);
    assertEquals(
      inspection.parserInputSha256,
      inspection.persistedReportSha256,
    );
    const replacement = report.replacement as Record<string, unknown>;
    assertEquals(replacement.producerReplacement, true);
    assertEquals(replacement.ackLossReplay, true);
    assertEquals(replacement.carryDiscarded, true);
    assertEquals(replacement.workerMainExecutions, 2);
    assertEquals(replacement.authorityTransitions, 2);
    assertEquals(replacement.workerHosts, 2);
    assertEquals(replacement.writerGeneration, "2");
    assertEquals(replacement.highwater, "2");
    assertEquals(
      (report.totalDrain as Record<string, unknown>).totalDrainForced,
      true,
    );
  } finally {
    if (!retainedReport) {
      await rm(reportPath).catch(() => undefined);
    }
  }
});
