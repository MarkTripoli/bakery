import { z } from "zod";
import {
  CHECK_KINDS,
  CHECK_BLOCKED_HOST_MAX_LENGTH,
  CHECK_BLOCKED_HOSTS_MAX_ITEMS,
  CHECK_OBSERVATION_MAX_ITEMS,
  CHECK_REASONS,
  CHECK_RESULTS,
  type CheckReason,
  deriveCheckVerdict,
  isCoherentCheckOutcome,
} from "@bakery/contracts/check-evidence";
import { REPOSITORY_RULE_KEYS } from "@bakery/contracts/repository-rules";
import {
  fieldIssue,
  refuseFields,
  schemaIssues,
} from "../../platform/refusal.ts";
import {
  CHECK_POLICY_MISSING_REASON,
  type CheckPins,
  type CommandPin,
} from "./check-pins.ts";
import { DigestSchema, nullable } from "./identity.ts";

/**
 * The worker's `quality.check` report as the server reads it, and the rules a
 * report must satisfy before any row is written. The registry already parsed
 * the wire shape; this parse gives typed access and fails closed if the two
 * ever disagree. Nothing in a report is an identity the server believes: the
 * server derives every identity from the job's own pins and only compares.
 */

/** `VALIDATION_FAILED` reason: the report contradicts what the server derived. */
export const CHECK_OUTPUT_MISMATCH_REASON = "check_output_mismatch";
/** `VALIDATION_FAILED` reason: an evidence reference is not the step's own. */
export const CHECK_EVIDENCE_INVALID_REASON = "check_evidence_invalid";

/** Longest process time one observation can report: the contract's one day. */
export const CHECK_DURATION_MAX_MS = 86_400_000;

/**
 * The reasons a worker can give for a command. The metadata reasons
 * (`rule_violation`, `metadata_missing`, ...) and the lifecycle reasons
 * (`awaiting_result`, `canceled`) never describe an executed command, so a
 * report carrying one is refused. `skipped` is accepted for a command the
 * worker did not start because its attempt budget was spent: it is
 * `unavailable`, carries no exit code and no duration, and blocks a required
 * check like any other missing evidence. A worker that claims it for a command
 * it could have run gains nothing: no unavailable result ever satisfies a
 * required check.
 */
export const COMMAND_CHECK_REASONS: readonly CheckReason[] = Object.freeze([
  "verified",
  "exit_nonzero",
  "browser_spec_failed",
  "signal",
  "deadline",
  "output_limit",
  "tool_missing",
  "command_not_started",
  "command_missing",
  "unsupported_checker",
  "revision_unavailable",
  "setup_failed",
  "blocked_host",
  "rule_binding_ambiguous",
  "skipped",
]);

const ReportEvidenceSchema = z.object({
  artifactId: z.uuid().describe(
    "Artifact that holds the captured output of one check.",
  ),
  versionId: z.uuid().describe(
    "Immutable version of that artifact; recorded as the row's evidence.",
  ),
  sha256: DigestSchema.describe(
    "Content digest of that version; it must equal the observation's outputDigest.",
  ),
}).strict().describe(
  "Immutable reference to the evidence artifact version of one observation.",
);

export type BaseTestRun = {
  readonly exitCode: number | null;
  readonly result: "failed" | "passed" | "unavailable";
};

export function baseTestRunOf(exitCode: number | null): BaseTestRun {
  return {
    exitCode,
    result: exitCode === null
      ? "unavailable"
      : exitCode === 0
      ? "passed"
      : "failed",
  };
}

const ReportObservationSchema = z.object({
  checkRunId: z.uuid().describe(
    "Row id the worker generated; it becomes the check_runs id and may never repeat.",
  ),
  checkId: z.string().min(1).max(100).describe(
    "Fixed policy command this observation belongs to.",
  ),
  kind: z.enum(CHECK_KINDS).describe(
    "What was checked; a worker observation is always a command.",
  ),
  ruleKey: nullable(
    z.enum(REPOSITORY_RULE_KEYS).describe("A repository rule key."),
    "no single enabled pinned rule binds the command.",
  ),
  result: z.enum(CHECK_RESULTS).describe("Observed outcome of the command."),
  reason: z.enum(CHECK_REASONS).describe("Why the command has that outcome."),
  exitCode: nullable(
    z.number().int().min(0).max(255).describe("Process exit code."),
    "the process produced no exit status.",
  ),
  durationMs: z.number().int().min(0).max(CHECK_DURATION_MAX_MS).describe(
    "Wall-clock milliseconds the command ran; zero when it never started.",
  ),
  outputDigest: nullable(
    DigestSchema.describe("SHA-256 of the captured output bytes."),
    "no output was captured.",
  ),
  evidence: nullable(
    ReportEvidenceSchema,
    "no evidence artifact was published.",
  ),
  blockedHosts: z.array(
    z.string().min(1).max(CHECK_BLOCKED_HOST_MAX_LENGTH).describe(
      "One exact lowercase host name.",
    ),
  ).min(1).max(CHECK_BLOCKED_HOSTS_MAX_ITEMS).optional().describe(
    "Hosts the command tried to reach that are not on the repository list; present only with the blocked_host reason.",
  ),
  baseExitCode: nullable(
    z.number().int().min(0).max(255).describe(
      "Exit code of the changed tests on the base commit.",
    ),
    "the base run could not finish.",
  ).optional().describe(
    "Exit code of the changed test files run on the base commit; present only when the command ran changed test files and passed on the head.",
  ),
}).strict().describe("One worker-reported observation of a fixed command.");

export const CheckReportSchema = z.object({
  allRequired: z.boolean().describe(
    "The worker's claim that every required command passed; the server recomputes it.",
  ),
  checkRunIds: z.array(z.uuid().describe("One reported row id.")).min(1).max(
    CHECK_OBSERVATION_MAX_ITEMS,
  ).describe("Row ids of the observations, in observation order."),
  failedCheckIds: z.array(z.uuid().describe("One failed required row id."))
    .max(CHECK_OBSERVATION_MAX_ITEMS).describe(
      "Row ids of required observations that did not pass, as the worker computed them.",
    ),
  observations: z.array(ReportObservationSchema).min(1).max(
    CHECK_OBSERVATION_MAX_ITEMS,
  ).describe("One observation per selected command, in input order."),
  headSha: z.string().min(1).describe("Commit the worker says it tested."),
  baseSha: z.string().min(1).describe("Base commit the worker says it echoed."),
  policyDigest: z.string().min(1).describe(
    "Effective policy digest the worker says it ran under.",
  ),
}).strict().describe(
  "A quality.check result as reported by the worker; every field is a claim.",
);

export type CheckReport = z.output<typeof CheckReportSchema>;
export type CheckReportObservation = CheckReport["observations"][number];

type ReportPath = readonly (string | number)[];

function reject(reason: string, path: ReportPath, message: string): never {
  return refuseFields([fieldIssue(path, message)], { reason });
}

function mismatch(path: ReportPath, message: string): never {
  return reject(CHECK_OUTPUT_MISMATCH_REASON, ["result", ...path], message);
}

/** Parses a result payload into a report, or refuses it as a mismatch. */
export function parseCheckReport(payload: unknown): CheckReport {
  const parsed = CheckReportSchema.safeParse(payload);
  if (!parsed.success) {
    refuseFields(schemaIssues(parsed.error, ["result"]), {
      reason: CHECK_OUTPUT_MISMATCH_REASON,
    });
  }
  return parsed.data;
}

/**
 * Decides the verdict of a report from its observations and the fixed policy
 * decisions. An empty decision list is a missing policy, never a delivery with
 * nothing to enforce: `deriveCheckVerdict` answers `allRequired: true` for
 * empty input, so the list is checked before it is asked.
 */
export function expectedVerdict(
  observations: ReadonlyArray<
    {
      checkRunId: string;
      checkId: string;
      result: CheckReportObservation["result"];
    }
  >,
  decisions: CheckPins["decisions"] | null | undefined,
) {
  if (!decisions || decisions.length === 0) {
    reject(
      CHECK_POLICY_MISSING_REASON,
      ["job", "checkPolicy"],
      "the job must hold a check policy with at least one decision",
    );
  }
  return deriveCheckVerdict(observations, decisions);
}

type BrokenRule = Readonly<{
  field: keyof CheckReportObservation;
  message: string;
}>;

function broken(
  field: keyof CheckReportObservation,
  message: string,
): BrokenRule {
  return { field, message };
}

function brokenOutcomeRule(
  { result, reason, exitCode, durationMs }: CheckReportObservation,
): BrokenRule | null {
  if (result === "passed") {
    if (exitCode !== 0) {
      return broken("exitCode", "must be 0 when result is passed");
    }
    if (reason !== "verified") {
      return broken("reason", "must be verified when result is passed");
    }
  } else if (result === "failed") {
    if (reason === "verified") {
      return broken("reason", "must not be verified when result is failed");
    }
    if (reason === "blocked_host" || reason === "exit_nonzero") {
      if (exitCode === 0) {
        return broken("exitCode", `must not be 0 when reason is ${reason}`);
      }
    } else if (exitCode !== null) {
      return broken("exitCode", `must be null when reason is ${reason}`);
    }
  } else {
    if (exitCode !== null) {
      return broken("exitCode", "must be null when result is unavailable");
    }
    if (durationMs !== 0) {
      return broken("durationMs", "must be 0 when result is unavailable");
    }
  }
  return null;
}

function brokenObservationRule(
  observation: CheckReportObservation,
  pin: CommandPin,
): BrokenRule | null {
  const { result, reason } = observation;
  if (observation.kind !== "command") {
    return broken("kind", "must be command");
  }
  if (!COMMAND_CHECK_REASONS.includes(reason)) {
    return broken("reason", "must be a reason a command can report");
  }
  if (
    !(result === "passed" || result === "failed" || result === "unavailable")
  ) {
    return broken("result", "must be passed, failed or unavailable");
  }
  if (!isCoherentCheckOutcome(result, reason)) {
    return broken("reason", `${reason} does not go with result ${result}`);
  }
  const outcome = brokenOutcomeRule(observation);
  if (outcome !== null) return outcome;
  if (
    (reason === "blocked_host") !== (observation.blockedHosts !== undefined)
  ) {
    return broken(
      "blockedHosts",
      "must be present exactly when reason is blocked_host",
    );
  }
  if (observation.ruleKey !== pin.ruleKey) {
    return broken("ruleKey", "must be the rule pinned for this command");
  }
  if (pin.ambiguous) {
    return result === "unavailable" &&
        (reason === "rule_binding_ambiguous" ||
          reason === "revision_unavailable")
      ? null
      : broken(
        "reason",
        "must be rule_binding_ambiguous or revision_unavailable when several rules bind the command",
      );
  }
  if (reason === "rule_binding_ambiguous") {
    return broken("reason", "needs several rules bound to the command");
  }
  if (reason === "unsupported_checker" && pin.ruleKey === null) {
    return broken("reason", "unsupported_checker needs a bound rule");
  }
  return null;
}

/**
 * Verifies a report against the pins and the attempt window. Pure: throws
 * `VALIDATION_FAILED` and writes nothing. `windowMs` is how long the attempt
 * has existed on the server clock; commands run one after the other inside it,
 * so their durations cannot add up to more.
 */
export function verifyCheckReport(
  report: CheckReport,
  pins: CheckPins,
  windowMs: number,
): void {
  const { observations } = report;
  // Exact selection, in input order: no extra, missing, duplicate or foreign id.
  if (observations.length !== pins.commands.length) {
    mismatch(
      ["observations"],
      `must hold exactly ${pins.commands.length} observations`,
    );
  }
  const misplaced = observations.findIndex((observation, index) =>
    observation.checkId !== pins.commands[index]!.checkId
  );
  if (misplaced !== -1) {
    mismatch(
      ["observations", misplaced, "checkId"],
      "must be the selected command at this position",
    );
  }
  const ids = observations.map(({ checkRunId }) => checkRunId);
  const repeated = ids.findIndex((id, index) => ids.indexOf(id) !== index);
  if (repeated !== -1) {
    mismatch(
      ["observations", repeated, "checkRunId"],
      "must be unique within the report",
    );
  }
  if (
    report.checkRunIds.length !== ids.length ||
    report.checkRunIds.some((id, index) => id !== ids[index])
  ) {
    mismatch(
      ["checkRunIds"],
      "must list the observation checkRunIds in observation order",
    );
  }
  // Precedence shared with the worker (`executeCheck` in check-runner.ts): the
  // worker tries the checkout before it plans any command, so an unreachable
  // revision is a property of the whole attempt and wins over every
  // per-command reason, `rule_binding_ambiguous` included. A report therefore
  // carries `revision_unavailable` for every command or for none; a mixture is
  // something no worker produces.
  const unreachable =
    observations.filter(({ reason }) => reason === "revision_unavailable")
      .length;
  if (unreachable !== 0 && unreachable !== observations.length) {
    mismatch(
      [
        "observations",
        observations.findIndex(({ reason }) =>
          reason !== "revision_unavailable"
        ),
        "reason",
      ],
      "revision_unavailable must apply to every command or to none",
    );
  }
  let total = 0;
  const versions = new Set<string>();
  observations.forEach((observation, index) => {
    const rule = brokenObservationRule(observation, pins.commands[index]!);
    if (rule !== null) {
      mismatch(["observations", index, rule.field], rule.message);
    }
    total += observation.durationMs;
    versions.add(verifiedEvidenceVersion(observation, index, versions));
  });
  if (!Number.isFinite(windowMs) || total > windowMs) {
    mismatch(
      ["observations"],
      `durationMs values must add up to at most ${windowMs}, the age of the attempt in milliseconds`,
    );
  }
  const verdict = expectedVerdict(observations, pins.decisions);
  if (report.allRequired !== verdict.allRequired) {
    mismatch(["allRequired"], "must follow from the observations and policy");
  }
  if (
    report.failedCheckIds.length !== verdict.failedCheckIds.length ||
    report.failedCheckIds.some((id, index) =>
      id !== verdict.failedCheckIds[index]
    )
  ) {
    mismatch(
      ["failedCheckIds"],
      "must list the failed required checkRunIds in observation order",
    );
  }
  for (const field of ["headSha", "baseSha", "policyDigest"] as const) {
    if (report[field] !== pins[field]) {
      mismatch([field], "must equal the value pinned for the job");
    }
  }
}

function verifiedEvidenceVersion(
  { evidence, outputDigest }: CheckReportObservation,
  index: number,
  earlier: ReadonlySet<string>,
): string {
  const refuse = (path: ReportPath, message: string): never =>
    reject(
      CHECK_EVIDENCE_INVALID_REASON,
      ["result", "observations", index, ...path],
      message,
    );
  if (evidence === null) return refuse(["evidence"], "is required");
  if (outputDigest === null) return refuse(["outputDigest"], "is required");
  if (evidence.sha256 !== outputDigest) {
    return refuse(["evidence", "sha256"], "must equal outputDigest");
  }
  if (earlier.has(evidence.versionId)) {
    return refuse(
      ["evidence", "versionId"],
      "must not repeat the evidence of another observation",
    );
  }
  return evidence.versionId;
}
