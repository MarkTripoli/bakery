import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import english from "../../packages/i18n/locales/en.json" with { type: "json" };
import {
  FAILURE_CODES,
  failureKindOf,
  hasStartedStep,
  runWaitOf,
  STALLED_AFTER_MS,
  stepFaultOf,
} from "../../apps/web/src/pages/task-run-wait/run-wait.ts";

const queuedAt = "2026-01-01T00:00:00.000Z";
const start = Date.parse(queuedAt);
const base = {
  status: "queued",
  queuedAt,
  now: start + 30_000,
  stepStarted: false,
};

const EXPECTED_CODES = {
  skills: [
    "SKILLS_UNAVAILABLE",
    "PREPARED_SKILL_ROOTS_REQUIRED",
    "PREPARED_SKILL_ROOTS_TOO_LARGE",
    "PREPARED_SKILL_ROOTS_UNSUPPORTED",
    "PREPARED_SKILL_ROOT_IDENTITY_MISMATCH",
    "PREPARED_SKILL_ROOT_INVALID",
    "PREPARED_SKILL_ROOT_OS_UNSUPPORTED",
    "SKILL_CACHE_ATTEMPT_NOT_INDEPENDENT",
    "SKILL_CACHE_ATTEMPT_PATH_EXISTS",
    "SKILL_CACHE_ATTEMPT_PATH_INVALID",
    "SKILL_CACHE_AUTHORITY_MISMATCH",
    "SKILL_CACHE_COMMIT_CHANGED",
    "SKILL_CACHE_COMMIT_INVALID",
    "SKILL_CACHE_COMMIT_MISSING",
    "SKILL_CACHE_CONTENT_INVALID",
    "SKILL_CACHE_DIRECTORY_UNSAFE",
    "SKILL_CACHE_FILE_UNSAFE",
    "SKILL_CACHE_IDENTITY_INVALID",
    "SKILL_CACHE_INVENTORY_INVALID",
    "SKILL_CACHE_LOCK_UNSAFE",
    "SKILL_CACHE_NOT_INITIALIZED",
    "SKILL_CACHE_OS_LOCK_UNSUPPORTED",
    "SKILL_CACHE_OS_UNSUPPORTED",
    "SKILL_CACHE_OWNER_INVALID",
    "SKILL_CACHE_PATH_INVALID",
    "SKILL_CACHE_RECORD_INVALID",
    "SKILL_CACHE_RELEASE_OWNER_MISMATCH",
    "SKILL_CACHE_ROOT_CHANGED",
    "SKILL_CACHE_SYMLINK",
    "SKILL_CACHE_WRITE_INCOMPLETE",
    "SKILL_MATERIALIZATION_ASSIGNMENT_CHANGED",
    "SKILL_MATERIALIZATION_AUTHORITY_CHANGED",
    "SKILL_MATERIALIZATION_AUTHORITY_MISMATCH",
    "SKILL_MATERIALIZATION_DUPLICATE_PIN",
    "SKILL_MATERIALIZATION_FILE_MISMATCH",
    "SKILL_MATERIALIZATION_PREPARE_AND_RELEASE_FAILED",
    "SKILL_MATERIALIZATION_RELEASE_FAILED",
    "SKILL_MATERIALIZATION_SESSION_MISMATCH",
    "SKILL_MATERIALIZER_REQUIRED",
    "WORKER_SKILL_FILE_IDENTITY_INVALID",
    "WORKER_SKILL_FILE_INTEGRITY_INVALID",
    "WORKER_SKILL_FILE_LENGTH_INVALID",
    "WORKER_SKILL_FILE_METADATA_INVALID",
    "WORKER_SKILL_FILE_REQUEST_INVALID",
    "WORKER_SKILL_FILE_TOO_LARGE",
    "WORKER_SKILL_MANIFEST_INVALID",
    "WORKER_SKILL_VERSION_AUTHORITY_INVALID",
    "WORKER_SKILL_VERSION_DIGEST_INVALID",
    "WORKER_SKILL_VERSION_INVENTORY_INVALID",
    "WORKER_SKILL_VERSION_PIN_INVALID",
    "WORKER_SKILL_VERSION_REQUEST_INVALID",
    "WORKER_SKILL_VERSION_RESPONSE_INVALID",
  ],
  clone: [
    "CHECKOUT_NAME_UNADDRESSABLE",
    "FREEFORM_CHECKOUT_REVISION_UNAVAILABLE",
    "FREEFORM_CHECKOUT_UNAVAILABLE",
  ],
  auth: [
    "login_expired",
    "CLAUDE_COORDINATOR_CREDENTIAL_UNAVAILABLE",
    "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    "CODEX_HARNESS_AUTH_FILE_INVALID",
    "CODEX_HARNESS_AUTH_SOURCE_INVALID",
    "CODEX_HARNESS_AUTH_UNAVAILABLE",
    "HARNESS_CREDENTIAL_FILE_INVALID",
    "PI_HARNESS_AUTH_FILE_INVALID",
    "PI_HARNESS_AUTH_SOURCE_INVALID",
    "PI_HARNESS_AUTH_UNAVAILABLE",
  ],
  spawn: [
    "HARNESS_NOT_ENABLED",
    "HARNESS_UNKNOWN",
    "HOME_REQUIRED_FOR_CLAUDE_HARNESS",
    "HOME_REQUIRED_FOR_CODEX_HARNESS",
    "HOME_REQUIRED_FOR_PI_HARNESS",
    "NATIVE_ACTION_START_FAILED",
    "WORKER_START_FAILED",
  ],
  timeout: [
    "CLAUDE_COORDINATOR_TIMEOUT",
    "CLAUDE_HARNESS_TIMEOUT",
    "CODEX_HARNESS_TIMEOUT",
    "PI_HARNESS_COMMAND_TIMEOUT",
    "PI_HARNESS_TIMEOUT",
  ],
  agentError: [
    "CLAUDE_COORDINATOR_EXIT_NONZERO",
    "CLAUDE_HARNESS_EXIT_NONZERO",
    "CODEX_HARNESS_EXIT_NONZERO",
    "PI_HARNESS_EXIT_NONZERO",
    "PI_HARNESS_PARSE_RESPONSE",
    "PI_HARNESS_RPC_CLOSED",
  ],
};

const byCode = (code: string) => failureKindOf({ code, failureKind: null });

test("a fresh queued run says it waits for a machine", () => {
  assertEquals(runWaitOf(base), { kind: "queued" });
});

test("a run queued for two minutes or more reads as stalled", () => {
  assertEquals(runWaitOf({ ...base, now: start + 4 * 60_000 }), {
    kind: "stalled",
    minutes: 4,
  });
  assertEquals(
    runWaitOf({ ...base, now: start + STALLED_AFTER_MS })?.kind,
    "stalled",
  );
  assertEquals(
    runWaitOf({ ...base, now: start + STALLED_AFTER_MS - 1 })?.kind,
    "queued",
  );
});

test("placement reasons win over the stall clock", () => {
  assertEquals(
    runWaitOf({
      ...base,
      now: start + 10 * 60_000,
      placementReason: "no_machine_online",
    }),
    { kind: "noMachine" },
  );
  assertEquals(
    runWaitOf({
      ...base,
      status: "running",
      stepStarted: true,
      placementReason: "no_permitted_account",
    }),
    { kind: "noSignIn" },
  );
});

test("a running run reads as queued until a step starts", () => {
  assertEquals(runWaitOf({ ...base, status: "running" })?.kind, "queued");
  assertEquals(
    runWaitOf({ ...base, status: "running", stepStarted: true }),
    null,
  );
  assertEquals(runWaitOf({ ...base, status: "failed" }), null);
});

test("steps that have not begun do not count as started", () => {
  assertEquals(hasStartedStep([{ status: "pending" }]), false);
  assertEquals(hasStartedStep([{ status: "running" }]), true);
});

test("the code table is exactly the listed codes", () => {
  assertEquals(FAILURE_CODES, EXPECTED_CODES);
});

test("every listed code maps to its kind", () => {
  for (const [kind, codes] of Object.entries(EXPECTED_CODES)) {
    for (const code of codes) assertEquals(byCode(code), kind);
  }
});

test("codes outside the table read as couldn't tell why", () => {
  for (
    const code of [
      "GIT_PUSH_REJECTED",
      "RUN_BRANCH_GIT_UNAVAILABLE",
      "GATEWAY_CONNECT_TIMEOUT",
      "HARNESS_CREDENTIAL_SECRETS_TOO_LARGE",
      "AGENT_SPAWN_POLICY_INVALID",
      "SOMETHING_ELSE",
      "skills_unavailable",
    ]
  ) assertEquals(byCode(code), null);
  assertEquals(failureKindOf({ code: null, failureKind: null }), null);
});

test("the server's failure kind wins over the code", () => {
  assertEquals(
    failureKindOf({ code: "GIT_PUSH_REJECTED", failureKind: "skill_cache" }),
    "skills",
  );
  assertEquals(
    failureKindOf({
      code: null,
      failureKind: "skill_cache_integrity",
    }),
    "skills",
  );
  assertEquals(
    failureKindOf({ code: "CLAUDE_HARNESS_TIMEOUT", failureKind: "other" }),
    "timeout",
  );
  assertEquals(
    failureKindOf({ code: null, failureKind: "toString" }),
    null,
  );
});

test("a step fault yields its code, kind and message", () => {
  assertEquals(
    stepFaultOf({
      code: "SKILL_CACHE_COMMIT_INVALID",
      failureKind: "skill_cache",
      detail: "The cache entry's commit record is invalid.",
    }),
    {
      code: "SKILL_CACHE_COMMIT_INVALID",
      failureKind: "skill_cache",
      message: "The cache entry's commit record is invalid.",
    },
  );
  assertEquals(
    stepFaultOf({
      code: "CHILD_RUN_STOPPED",
      message: "The child run stopped.",
    }),
    {
      code: "CHILD_RUN_STOPPED",
      failureKind: null,
      message: "The child run stopped.",
    },
  );
  assertEquals(stepFaultOf("text"), {
    code: null,
    failureKind: null,
    message: null,
  });
  assertEquals(stepFaultOf([{ code: "X" }]).code, null);
});

test("every failure kind has an English phrase", () => {
  const catalog = english as Record<string, string>;
  for (const kind of Object.keys(EXPECTED_CODES)) {
    assertEquals(typeof catalog[`tasks.run.failureKind.${kind}`], "string");
  }
});
