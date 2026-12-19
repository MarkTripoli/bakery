import { test } from "node:test";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";
import { registeredWorkerActionInputSchema } from "../../packages/contracts/src/contracts.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import { classifyArtifactMedia } from "../../apps/server/src/modules/knowledge/media.ts";
import { WorkerRequestError } from "../../apps/worker/src/client.ts";
import {
  executeTaskBrief,
  type PublishArtifact,
  publishFailureOutcome,
  renderTaskBrief,
  retryingPublish,
  taskBriefArtifactName,
} from "../../apps/worker/src/task-brief.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { isPlacementFault } from "../../packages/persistence/src/attempts.ts";

const profile = {
  id: crypto.randomUUID(),
  revision: 3,
  digest: "a".repeat(64),
  baseSha: null,
};
const repositoryId = crypto.randomUUID();
const binding = { repositoryId, profile };
const decoder = new TextDecoder();

async function bytesDigest(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

const HOSTILE_DESCRIPTION = [
  "<form action=x><script>alert(1)</script></form>",
  "<!doctype html><html onload=x>",
  "tag & ampersand > angle",
  "ctl \u0001 \u000b \u007f \u0008 \u000c",
  "tab\there\nline\rbreak",
  'quote " backslash \\ emoji \u{1F600} euro €',
].join("\n");

function input(title: string, description: string) {
  return {
    brief: { title, description, taskType: "feature" },
    repositoryId,
  };
}

function forbiddenByte(byte: number): boolean {
  return byte === 0x3c || byte === 0x3e || byte === 0x26 || byte === 0x7f ||
    (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
}

test("task brief rendering is byte-stable and round-trips", () => {
  const first = renderTaskBrief(
    input("<script>", HOSTILE_DESCRIPTION),
    binding,
  );
  const second = renderTaskBrief(
    input("<script>", HOSTILE_DESCRIPTION),
    binding,
  );
  assertEquals(first.bytes, second.bytes);
  assertEquals(first.mediaType, "application/json");
  const parsed = JSON.parse(decoder.decode(first.bytes));
  assertEquals(parsed, {
    schema: "bakery.task-brief/v1",
    title: "<script>",
    taskType: "feature",
    description: HOSTILE_DESCRIPTION,
    repositoryId,
    profile: { id: profile.id, revision: 3, digest: profile.digest },
    baseSha: null,
  });
  // Keys are sorted, so the canonical text is independent of insertion order.
  const keys = Object.keys(parsed);
  assertEquals(keys, [...keys].sort());
});

test("task brief bytes hold no tag opener, DEL or C0 control byte", () => {
  const rendered = renderTaskBrief(
    input("<!doctype html><form>", HOSTILE_DESCRIPTION),
    binding,
  );
  const offenders = [...rendered.bytes].filter(forbiddenByte);
  assertEquals(offenders, []);
  const text = decoder.decode(rendered.bytes);
  for (
    const escape of [
      "\\u003c",
      "\\u003e",
      "\\u0026",
      "\\u007f",
      "\\u0001",
      "\\u000b",
      "\\u0008",
      "\\u000c",
    ]
  ) assert(text.includes(escape), `missing ${escape}`);
  // Tab, line feed and carriage return use the standard short JSON escapes.
  for (const escape of ["\\t", "\\n", "\\r"]) assert(text.includes(escape));
});

test("tag-like briefs pass the server media sniffer as safe JSON", () => {
  for (
    const tag of [
      "<form>",
      "<script>",
      "<!doctype html>",
      "<svg onload=x>",
      "<html><body>",
    ]
  ) {
    const rendered = renderTaskBrief(input(tag, tag.repeat(5000)), binding);
    assert(rendered.bytes.byteLength > 4096);
    assert(!rendered.bytes.subarray(0, 4096).includes(0x3c));
    const decision = classifyArtifactMedia({
      declaredType: rendered.mediaType,
      content: rendered.bytes,
    });
    assert(decision !== null, `rejected ${tag}`);
    assertEquals(decision.safety, "safe");
  }
});

async function assignment(): Promise<JobAssignment> {
  const config = {
    schemaVersion: 1,
    workflow: { kind: "fixed" },
    branches: { base: "main", allowedPatterns: ["feature/*"] },
    worktree: { root: ".bakery/worktrees" },
  };
  return {
    jobId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    leaseToken: "lease",
    fence: "4",
    action: "task.brief",
    skillRefs: [],
    input: {
      ...input("Title", "Body"),
      repositoryProfile: {
        organizationId: crypto.randomUUID(),
        applicationId: crypto.randomUUID(),
        repositoryId,
        id: profile.id,
        revision: profile.revision,
        digest: await sha256Hex(canonicalJson(config)),
        config,
        observationId: null,
        observationDigest: null,
        baseSha: null,
      },
    },
  } as unknown as JobAssignment;
}

test("executeTaskBrief publishes once with a fenced key and returns the artifact", async () => {
  const value = await assignment();
  const requests: Parameters<PublishArtifact>[0][] = [];
  const outcome = await executeTaskBrief(
    value,
    new AbortController().signal,
    async (request) => {
      requests.push(request);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await bytesDigest(request.bytes),
      };
    },
  );
  assertEquals(outcome.status, "completed");
  assertEquals(requests.length, 1);
  assertEquals(requests[0].idempotencyKey, `brief:${value.jobId}:4`);
  assertEquals(requests[0].name, taskBriefArtifactName(value.jobId, 4));
  assertEquals(requests[0].mediaType, "application/json");
  assertEquals(requests[0].artifactType, "plan");
  assert(
    outcome.status === "completed" &&
      (outcome.result as { artifact: { sha256: string } }).artifact.sha256 ===
        await bytesDigest(requests[0].bytes),
  );
});

test("executeTaskBrief rejects a returned digest that differs from the bytes", async () => {
  const outcome = await executeTaskBrief(
    await assignment(),
    new AbortController().signal,
    () =>
      Promise.resolve({
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: "0".repeat(64),
      }),
  );
  assertEquals(outcome.status, "failed");
  assert(
    outcome.status === "failed" &&
      (outcome.fault as { code: string }).code ===
        "TASK_BRIEF_ARTIFACT_DIGEST_MISMATCH",
  );
});

test("executeTaskBrief yields canceled with proven termination before publishing", async () => {
  const controller = new AbortController();
  controller.abort();
  let published = false;
  const outcome = await executeTaskBrief(
    await assignment(),
    controller.signal,
    () => {
      published = true;
      return Promise.reject(new Error("must not publish"));
    },
  );
  assertEquals(published, false);
  assertEquals(outcome.status, "canceled");
  const cancellation = (outcome as { cancellation: Record<string, unknown> })
    .cancellation;
  assertEquals(cancellation.processExited, true);
  assertEquals(cancellation.cleanupStatus, "complete");
  assertEquals(cancellation.terminationStatus, "confirmed");
});

test("executeTaskBrief faults on an invalid input instead of publishing", async () => {
  const value = await assignment();
  (value.input as Record<string, unknown>).brief = { title: "" };
  const outcome = await executeTaskBrief(
    value,
    new AbortController().signal,
    () => Promise.reject(new Error("must not publish")),
  );
  assertEquals(outcome.status, "failed");
  assert(
    outcome.status === "failed" &&
      (outcome.fault as { code: string }).code === "TASK_BRIEF_INPUT_INVALID",
  );
});

test("executeTaskBrief propagates a publish failure to the supervisor", async () => {
  await assertRejects(
    async () =>
      await executeTaskBrief(
        await assignment(),
        new AbortController().signal,
        () => Promise.reject(new Error("publish failure propagates")),
      ),
    Error,
    "publish failure propagates",
  );
});

test("publish failures map to canceled, a retryable fault, or propagate", () => {
  const live = new AbortController().signal;
  const aborted = AbortSignal.abort();
  assertEquals(
    publishFailureOutcome(new Error("x"), aborted).status,
    "canceled",
  );
  const transient = publishFailureOutcome(
    new WorkerRequestError("WORKER_NETWORK_ERROR", null, true),
    live,
  );
  assertEquals(transient.status, "failed");
  assert(transient.status === "failed");
  const fault = transient.fault as { retryable: boolean; code: string };
  assertEquals(fault.retryable, true);
  assertEquals(fault.code, "ARTIFACT_PUBLISH_UNAVAILABLE");
  for (const code of ["LEASE_EXPIRED", "LEASE_FENCED"]) {
    const lease = new WorkerRequestError(code, 409, true);
    try {
      publishFailureOutcome(lease, live);
      throw new Error("expected throw");
    } catch (error) {
      assertEquals(error, lease);
    }
  }
  assertEquals(
    publishFailureOutcome(
      new WorkerRequestError("INTERNAL", 500, false),
      live,
    ).status,
    "failed",
  );
  const fatal = new WorkerRequestError("WORKER_HTTP_409", 409, false);
  try {
    publishFailureOutcome(fatal, live);
    throw new Error("expected throw");
  } catch (error) {
    assertEquals(error, fatal);
  }
});

const ref = { sha256: "f".repeat(64) } as Awaited<ReturnType<PublishArtifact>>;
const publishRequest = {
  idempotencyKey: "check:job:1:lint",
  artifactType: "check",
  mediaType: "application/json",
  name: "check.json",
  bytes: new Uint8Array([1]),
} as Parameters<PublishArtifact>[0];
const fastRetry = { attempts: 3, backoffMs: [5, 10] };

function scriptedPublish(failures: readonly unknown[]) {
  const calls: number[] = [];
  const publish: PublishArtifact = () => {
    calls.push(calls.length);
    const failure = failures[calls.length - 1];
    return failure === undefined
      ? Promise.resolve(ref)
      : Promise.reject(failure);
  };
  return { calls, publish };
}

test("an artifact upload that stalls twice is retried and the step gets the artifact (#2032)", async () => {
  const unavailable = new WorkerRequestError("WORKER_HTTP_503", 503, true);
  const { calls, publish } = scriptedPublish([unavailable, unavailable]);
  const waits: number[] = [];
  const result = await retryingPublish(publish, fastRetry, (ms) => {
    waits.push(ms);
    return Promise.resolve();
  })(publishRequest, new AbortController().signal);
  assertEquals(result, ref);
  assertEquals(calls.length, 3);
  assertEquals(waits, [5, 10]);
});

test("a lease loss, a refusal or a cancel stops the upload retry at once (#2032)", async () => {
  for (
    const failure of [
      new WorkerRequestError("LEASE_EXPIRED", 409, true),
      new WorkerRequestError("WORKER_HTTP_409", 409, false),
    ]
  ) {
    const { calls, publish } = scriptedPublish([failure]);
    await assertRejects(() =>
      retryingPublish(publish, fastRetry, () => Promise.resolve())(
        publishRequest,
        new AbortController().signal,
      )
    );
    assertEquals(calls.length, 1);
  }
  const unavailable = new WorkerRequestError("WORKER_HTTP_503", 503, true);
  const { calls, publish } = scriptedPublish([unavailable, unavailable]);
  await assertRejects(() =>
    retryingPublish(publish, fastRetry, () => Promise.resolve())(
      publishRequest,
      AbortSignal.abort(),
    )
  );
  assertEquals(calls.length, 1);
});

test("an upload that keeps failing ends as a retryable dependency fault (#2032)", async () => {
  const unavailable = new WorkerRequestError(
    "WORKER_NETWORK_ERROR",
    null,
    true,
  );
  const { calls, publish } = scriptedPublish([
    unavailable,
    unavailable,
    unavailable,
  ]);
  let thrown: unknown;
  try {
    await retryingPublish(publish, fastRetry, () => Promise.resolve())(
      publishRequest,
      new AbortController().signal,
    );
  } catch (error) {
    thrown = error;
  }
  assertEquals(calls.length, 3);
  const outcome = publishFailureOutcome(thrown, new AbortController().signal);
  assert(outcome.status === "failed");
  const fault = outcome.fault as { retryable: boolean; code: string };
  assertEquals(fault.code, "ARTIFACT_PUBLISH_UNAVAILABLE");
  assertEquals(fault.retryable, true);
});

test("a cancel during the upload backoff stops before another try (#2032)", async () => {
  const unavailable = new WorkerRequestError("WORKER_HTTP_503", 503, true);
  const { calls, publish } = scriptedPublish([unavailable, unavailable]);
  const controller = new AbortController();
  await assertRejects(() =>
    retryingPublish(publish, fastRetry, () => {
      controller.abort();
      return Promise.resolve();
    })(publishRequest, controller.signal)
  );
  assertEquals(calls.length, 1);
});

test("only the artifact publish fault joins the placement retry, not every dependency fault (#2032)", () => {
  assert(isPlacementFault("ARTIFACT_PUBLISH_UNAVAILABLE"));
  assert(isPlacementFault("CHECK_REVISION_UNAVAILABLE"));
  assert(!isPlacementFault("DEPENDENCY_UNAVAILABLE"));
});

test("brief artifact names are unique per job and fence", () => {
  assertEquals(taskBriefArtifactName("j", "3"), "task-brief-j-3.json");
  assert(taskBriefArtifactName("j", "1") !== taskBriefArtifactName("j", "3"));
});

test("task brief renders the approved plan and stays byte-stable", () => {
  const withPlan = {
    brief: {
      title: "t",
      description: "d",
      taskType: "feature",
      approvedPlan: {
        planRevisionId: crypto.randomUUID(),
        revision: 2,
        digest: "e".repeat(64),
        title: "Plan",
        steps: [{ id: "s1", title: "Step", detail: "<do it>" }],
      },
    },
    repositoryId,
  };
  const first = renderTaskBrief(withPlan, binding);
  assertEquals(first.bytes, renderTaskBrief(withPlan, binding).bytes);
  const parsed = JSON.parse(decoder.decode(first.bytes));
  assertEquals(parsed.approvedPlan, withPlan.brief.approvedPlan);
  assertEquals(forbiddenByteCount(first.bytes), 0);
});

function forbiddenByteCount(bytes: Uint8Array): number {
  return [...bytes].filter(forbiddenByte).length;
}

const repositoryFreeInput = {
  brief: { title: "Brief", description: "Write a post.", taskType: "feature" },
};

test("a brief without a repository is a valid task.brief input and renders without repository fields (#442)", () => {
  assert(
    registeredWorkerActionInputSchema("task.brief").safeParse(
      repositoryFreeInput,
    ).success,
  );
  const parsed = JSON.parse(
    decoder.decode(renderTaskBrief(repositoryFreeInput, null).bytes),
  );
  assertEquals(parsed, {
    schema: "bakery.task-brief/v1",
    title: "Brief",
    taskType: "feature",
    description: "Write a post.",
  });
});

test("a repository-free brief reaches the worker and is published once (#442)", async () => {
  const value = {
    jobId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    leaseToken: "lease",
    fence: "2",
    action: "task.brief",
    skillRefs: [],
    input: repositoryFreeInput,
  } as unknown as JobAssignment;
  const requests: Parameters<PublishArtifact>[0][] = [];
  const outcome = await executeTaskBrief(
    value,
    new AbortController().signal,
    async (request) => {
      requests.push(request);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await bytesDigest(request.bytes),
      };
    },
  );
  assertEquals(outcome.status, "completed");
  assertEquals(requests.length, 1);
  assertEquals(
    Object.keys(JSON.parse(decoder.decode(requests[0].bytes))),
    ["description", "schema", "taskType", "title"],
  );
});

test("a brief that names a repository without its profile, or a profile without a repository, is refused (#442)", async () => {
  const bound = await assignment();
  delete (bound.input as Record<string, unknown>).repositoryProfile;
  const unbound = await assignment();
  delete (unbound.input as Record<string, unknown>).repositoryId;
  for (const value of [bound, unbound]) {
    const outcome = await executeTaskBrief(
      value,
      new AbortController().signal,
      () => Promise.reject(new Error("must not publish")),
    );
    assert(
      outcome.status === "failed" &&
        (outcome.fault as { code: string }).code === "TASK_BRIEF_INPUT_INVALID",
    );
  }
});
