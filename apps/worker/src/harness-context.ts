/**
 * Gives a coding harness the inputs its step declared.
 *
 * The assignment pins each declared input slot (`contextInputs`). Before the
 * harness starts, the pinned bytes are written into a context directory inside
 * the attempt root, and the rendered `CONTEXT.md` index is appended to the
 * prompt, so the step is told which files it has and which digest each one was
 * pinned to instead of guessing.
 *
 * Three rules carry over from the check runner:
 * - A step with no pinned inputs is untouched: no directory, no prompt text.
 * - The bytes are the ones admission pinned. They come from the attempt's
 *   context route and are checked against the pinned digest after they are
 *   written; a mismatch refuses the attempt before the harness starts.
 * - The index names where the bytes are and carries no instruction taken from
 *   an input.
 */

import { join } from "node:path";
import { type AttemptProof, attemptProofOf } from "./client.ts";
import type { ContextDocument } from "./context-document.ts";
import { verifyContextTree } from "./context-digest.ts";
import type { ExecutionOutcome } from "./executor.ts";
import { harnessFault } from "./harness-common.ts";
import { prepareHarnessSkills } from "./harness-skills.ts";
import type { FreeformFaultNaming } from "./harness-freeform.ts";
import {
  describeSeedingFault,
  fetcherForAttempt,
  seedContext,
  servedBytes,
} from "./context-seed.ts";
import type { AttemptContextSlice } from "./client.ts";
import { renderContextDocument } from "./context-document.ts";
import type { JobAssignment, PreparedSkillContext } from "./types.ts";

/** Reads the bytes the server pinned for one attempt. */
export type ReadAttemptContext = (
  attemptId: string,
  proof: AttemptProof,
) => Promise<AttemptContextSlice>;

/** The step key the index shows for a harness step; the assignment carries no run. */
const HARNESS_CONTEXT_STEP_KEY = "harness";

export type HarnessContext =
  | Readonly<{
    ok: true;
    /** The directory the inputs were written to; absent when there are none. */
    contextDir?: string;
    document?: ContextDocument;
    promptSection: string;
    documentSection: string;
    skillSection: string;
    skillDirectories: readonly string[];
  }>
  | Readonly<{
    ok: false;
    /** Suffix the adapter appends to its own fault prefix. */
    code:
      | "CONTEXT_READER_MISSING"
      | "CONTEXT_UNREADABLE"
      | "CONTEXT_UNMATERIALIZABLE"
      | "SKILLS_UNAVAILABLE";
    detail: string;
    status: number;
    retryable: boolean;
  }>;

export async function prepareHarnessContext(
  options: Parameters<typeof preparePinnedInputs>[0] & {
    stateDir?: string;
    preparedSkills?: PreparedSkillContext;
    canReadFiles?: boolean;
  },
): Promise<HarnessContext> {
  const skills = await prepareHarnessSkills(options);
  if (!skills.ok) {
    return {
      ok: false,
      code: "SKILLS_UNAVAILABLE",
      detail: skills.detail,
      status: 500,
      retryable: false,
    };
  }
  const inputs = await preparePinnedInputs(options);
  if (!inputs.ok) return inputs;
  return {
    ...inputs,
    promptSection: `${inputs.promptSection}${skills.promptSection}`,
    documentSection: inputs.promptSection,
    skillSection: skills.promptSection,
    skillDirectories: skills.directories,
  };
}

async function preparePinnedInputs(options: {
  assignment: JobAssignment;
  /** The attempt's private root; removed with it when the attempt ends. */
  attemptRoot: string;
  /** What the step is asked to do, one sentence, shown as the index's goal. */
  goal: string;
  /** Where the harness edits files, shown as the index's output directory. */
  workDir: string;
  readAttemptContext?: ReadAttemptContext;
  readsLargeInputsOnDemand?: boolean;
  readRetry?: Partial<ContextReadRetry>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<
  | Omit<
    Extract<HarnessContext, { ok: true }>,
    "skillDirectories" | "documentSection" | "skillSection"
  >
  | Extract<HarnessContext, { ok: false }>
> {
  const pins = options.assignment.contextInputs ?? [];
  if (pins.length === 0) return { ok: true, promptSection: "" };
  const read = options.readAttemptContext;
  if (read === undefined) {
    return {
      ok: false,
      code: "CONTEXT_READER_MISSING",
      detail:
        "The assignment pins context inputs but this harness has no reader for them; no process started.",
      status: 500,
      retryable: false,
    };
  }
  const proof = attemptProofOf(options.assignment);
  if (proof === null) {
    return {
      ok: false,
      code: "CONTEXT_READER_MISSING",
      detail:
        "The assignment pins context inputs but carries no lease proof to read them with; no process started.",
      status: 500,
      retryable: false,
    };
  }
  const contextDir = join(options.attemptRoot, "context");
  const retry = { ...DEFAULT_CONTEXT_READ_RETRY, ...options.readRetry };
  const sleep = options.sleep ?? defaultSleep;
  let tries = 0;
  try {
    const slice = await readWithRetry(
      () => read(options.assignment.attemptId, proof),
      retry,
      sleep,
      (count) => {
        tries = count;
      },
    );
    const fetch = await fetcherForAttempt(() =>
      Promise.resolve(servedBytes(slice))
    );
    const seeding = await seedContext(
      {
        // The assignment names a job and an attempt, never a run, so the job id
        // is the most specific identifier the worker holds.
        runId: options.assignment.jobId,
        stepKey: HARNESS_CONTEXT_STEP_KEY,
        goal: options.goal,
        outputs: [],
        facts: slice.facts?.facts ?? [],
        factsOmitted: slice.facts?.omitted ?? 0,
        seatMemory: slice.seatMemory ?? null,
        contextDir,
        outputDir: options.workDir,
      },
      pins,
      fetch,
      { readsLargeInputsOnDemand: options.readsLargeInputsOnDemand },
    );
    if (!seeding.ok) {
      return {
        ok: false,
        code: "CONTEXT_UNMATERIALIZABLE",
        detail: seeding.faults.map(describeSeedingFault).join("; "),
        status: 500,
        retryable: false,
      };
    }
    return {
      ok: true,
      contextDir,
      document: seeding.document,
      promptSection:
        `\n\nContext for this step (CONTEXT.md in ${contextDir}):\n\n${
          renderContextDocument(seeding.document)
        }`,
    };
  } catch (error) {
    // The reader throwing is the host talking, not the run: nothing was
    // materialized and nothing is claimed about the pins.
    return {
      ok: false,
      code: "CONTEXT_UNREADABLE",
      detail: `The attempt's pinned inputs could not be read: ${
        error instanceof Error ? error.message : String(error)
      } (after ${tries} ${tries === 1 ? "attempt" : "attempts"})`,
      status: 503,
      retryable: true,
    };
  }
}

export type ContextReadRetry = Readonly<{
  attempts: number;
  backoffMs: number;
}>;

export const DEFAULT_CONTEXT_READ_RETRY: ContextReadRetry = {
  attempts: 2,
  backoffMs: 2_000,
};

const RETRYABLE_READ_CODES = new Set([
  "WORKER_REQUEST_DEADLINE",
  "WORKER_NETWORK_ERROR",
]);

function isRetryableRead(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, retryable } = error as { code?: unknown; retryable?: unknown };
  if (typeof code === "string" && RETRYABLE_READ_CODES.has(code)) return true;
  return retryable === true;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readWithRetry(
  read: () => Promise<AttemptContextSlice>,
  retry: ContextReadRetry,
  sleep: (ms: number) => Promise<void>,
  onTry: (count: number) => void,
): Promise<AttemptContextSlice> {
  const attempts = Math.max(1, retry.attempts);
  for (let count = 1;; count++) {
    onTry(count);
    try {
      return await read();
    } catch (error) {
      if (count >= attempts || !isRetryableRead(error)) throw error;
      await sleep(retry.backoffMs * 2 ** (count - 1));
    }
  }
}

const OUTPUT_REFUSED = "Its output was not accepted.";
const STEP_CAUSED_READ_ERRORS = new Set([
  "EACCES",
  "EPERM",
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "ENAMETOOLONG",
]);

export async function contextChangeDetail(
  contextDir: string,
  document: ContextDocument,
): Promise<string | null> {
  try {
    const faults = await verifyContextTree(contextDir, document);
    if (faults.length === 0) return null;
    const changes = new Set(
      faults.map((fault) => {
        if (fault.reason === "added") return "a file was added beside them";
        if (fault.reason === "replaced") {
          return "the folder holding them was replaced";
        }
        return `${fault.path} is ${fault.reason}`;
      }),
    );
    return `The step changed its own pinned inputs: ${
      [...changes].join("; ")
    }. ${OUTPUT_REFUSED}`;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code !== "string" || !STEP_CAUSED_READ_ERRORS.has(code)) {
      throw error;
    }
    return `The step left its pinned inputs unreadable. ${OUTPUT_REFUSED}`;
  }
}

export async function changedContextFault(
  context: HarnessContext,
  naming: FreeformFaultNaming,
): Promise<ExecutionOutcome | null> {
  if (!context.ok || context.contextDir === undefined) return null;
  if (context.document === undefined) return null;
  const detail = await contextChangeDetail(
    context.contextDir,
    context.document,
  );
  return detail === null ? null : harnessFault(
    `${naming.prefix}_CONTEXT_CHANGED`,
    detail,
    409,
    false,
    naming.title,
  );
}
