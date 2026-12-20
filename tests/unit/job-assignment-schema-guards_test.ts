import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  contractSchemas,
  jobAssignmentPayloadSchema,
  unfundedJobAssignmentPayloadSchema,
} from "../../packages/contracts/src/contracts.ts";

const ids = {
  jobId: "11111111-1111-4111-8111-111111111111",
  attemptId: "22222222-2222-4222-8222-222222222222",
  workerHostId: "33333333-3333-4333-8333-333333333333",
  agentVersionId: "44444444-4444-4444-8444-444444444444",
  installationReservationId: "55555555-5555-4555-8555-555555555555",
  researchArtifact: "66666666-6666-4666-8666-666666666666",
  repositoryId: "77777777-7777-4777-8777-777777777777",
};

const billing = {
  // Shape-only values; this test does not claim a funded reservation or execution.
  provider: "openai",
  billingAccountId: "shape-only-billing-account",
  model: "gpt-6.2-sol",
  billingRoute: "api" as const,
  maxTokens: 1000,
  maxUsdReservation: 1,
  pricingMetadataSnapshot:
    "shape-only metadata; not an authorization or funding claim",
};

type FixtureAction = "rpi.design" | "quality.check" | "harness.implement";

function validAssignment(
  action: FixtureAction,
): Record<string, unknown> {
  return {
    jobId: ids.jobId,
    attemptId: ids.attemptId,
    workerHostId: ids.workerHostId,
    leaseToken: "lease-token-fixture",
    fence: "1",
    leaseExpiresAt: "2026-10-06T12:00:00.000Z",
    action,
    requirements: {},
    input: action === "rpi.design"
      ? { researchArtifact: ids.researchArtifact }
      : action === "harness.implement"
      ? {
        repositoryId: ids.repositoryId,
        planArtifact: ids.researchArtifact,
        startFresh: true,
      }
      : { repositoryId: ids.repositoryId, revision: "base", checks: ["test"] },
    currentCheckpoints: [],
    agentConfig: {},
    skillRefs: [],
    agentVersionId: ids.agentVersionId,
    billing,
    installationReservationId: ids.installationReservationId,
    sealedCredentialOperation: null,
  };
}

function validPayload(
  action: FixtureAction,
): Record<string, unknown> {
  const assignment = validAssignment(action);
  return {
    action: assignment.action,
    requirements: assignment.requirements,
    input: assignment.input,
    currentCheckpoints: assignment.currentCheckpoints,
    agentConfig: assignment.agentConfig,
    skillRefs: assignment.skillRefs,
    agentVersionId: assignment.agentVersionId,
    billing: assignment.billing,
    installationReservationId: assignment.installationReservationId,
  };
}

const assignmentSchema = contractSchemas.JobAssignment;

test("an implement assignment that asks to start fresh passes both payload schemas", () => {
  const payload = validPayload("harness.implement");
  assertEquals(jobAssignmentPayloadSchema.safeParse(payload).success, true);
  assertEquals(
    unfundedJobAssignmentPayloadSchema.safeParse(payload).success,
    true,
  );
});

test("step notes on an unstarted step are accepted in the input of a payload", () => {
  const payload = validPayload("quality.check");
  payload.input = {
    ...(payload.input as Record<string, unknown>),
    stepNotes: ["Check the flaky suite first."],
  };
  assertEquals(jobAssignmentPayloadSchema.safeParse(payload).success, true);
  assertEquals(
    unfundedJobAssignmentPayloadSchema.safeParse(payload).success,
    true,
  );
});

test("step notes that are not a list of texts are refused on the input", () => {
  const payload = validPayload("quality.check");
  payload.input = {
    ...(payload.input as Record<string, unknown>),
    stepNotes: "one note",
  };
  const result = jobAssignmentPayloadSchema.safeParse(payload);
  assert(!result.success);
  assertEquals(result.error.issues.map((issue) => issue.path), [["input"]]);
});

test("more step notes than one step may hold are refused on the input", () => {
  const payload = validPayload("quality.check");
  payload.input = {
    ...(payload.input as Record<string, unknown>),
    stepNotes: Array.from({ length: 21 }, (_, index) => `note ${index}`),
  };
  assertEquals(jobAssignmentPayloadSchema.safeParse(payload).success, false);
});

test("an unknown input key is still refused next to step notes", () => {
  const payload = validPayload("quality.check");
  payload.input = {
    ...(payload.input as Record<string, unknown>),
    stepNotes: ["note"],
    surprise: true,
  };
  assertEquals(jobAssignmentPayloadSchema.safeParse(payload).success, false);
});

const continuedHead = "0123456789abcdef0123456789abcdef01234567";

function withContinueFrom(action: FixtureAction): Record<string, unknown> {
  const payload = validPayload(action);
  return {
    ...payload,
    input: {
      ...(payload.input as Record<string, unknown>),
      continueFrom: continuedHead,
    },
  };
}

test("an implement assignment that continues an open pull request passes both payload schemas", () => {
  const payload = withContinueFrom("harness.implement");
  assertEquals(jobAssignmentPayloadSchema.safeParse(payload).success, true);
  assertEquals(
    unfundedJobAssignmentPayloadSchema.safeParse(payload).success,
    true,
  );
});

test("an implement assignment refuses a continueFrom that is not a full commit SHA", () => {
  const payload = withContinueFrom("harness.implement");
  (payload.input as Record<string, unknown>).continueFrom = "abc123";
  const result = jobAssignmentPayloadSchema.safeParse(payload);
  assert(!result.success);
  assertEquals(result.error.issues.map((issue) => issue.path), [["input"]]);
});

for (const action of ["rpi.design", "quality.check"] as const) {
  test(`a ${action} assignment carrying continueFrom is refused on its input`, () => {
    for (
      const schema of [
        jobAssignmentPayloadSchema,
        unfundedJobAssignmentPayloadSchema,
      ]
    ) {
      const result = schema.safeParse(withContinueFrom(action));
      assert(!result.success);
      assertEquals(
        result.error.issues.map((issue) => issue.path),
        [["input"]],
      );
    }
  });
}

function issues(result: ReturnType<typeof assignmentSchema.safeParse>) {
  assert(!result.success);
  return result.error.issues;
}

test("valid full model assignment passes the exported JobAssignment schema", () => {
  assertEquals(
    assignmentSchema.safeParse(validAssignment("rpi.design")).success,
    true,
  );
});

for (
  const field of [
    "agentVersionId",
    "billing",
    "installationReservationId",
  ] as const
) {
  test(`assignment structurally rejects omitted required nullable ${field}`, () => {
    const candidate: Record<string, unknown> = {
      ...validAssignment("rpi.design"),
    };
    delete candidate[field];
    assertEquals(
      issues(assignmentSchema.safeParse(candidate)).map((issue) => ({
        code: issue.code,
        path: issue.path,
        message: issue.message,
      })),
      [{ code: "invalid_union", path: [field], message: "Invalid input" }],
    );
  });
}

test("model assignment rejects null agentVersionId", () => {
  const candidate = {
    ...validAssignment("rpi.design"),
    agentVersionId: null,
  };
  assertEquals(issues(assignmentSchema.safeParse(candidate)), [
    {
      code: "custom",
      path: ["agentVersionId"],
      message: "agentVersionId is required for model actions",
    },
  ]);
});

test("model assignment permits no billing policy and no reservation", () => {
  const candidate = {
    ...validAssignment("rpi.design"),
    billing: null,
    installationReservationId: null,
  };
  assertEquals(assignmentSchema.safeParse(candidate).success, true);
});

test("unfunded stored payload permits no billing but needs an agent version", () => {
  const candidate = {
    ...validPayload("rpi.design"),
    billing: null,
    installationReservationId: null,
  };
  assertEquals(
    unfundedJobAssignmentPayloadSchema.safeParse(candidate).success,
    true,
  );
  assertEquals(
    unfundedJobAssignmentPayloadSchema.safeParse({
      ...candidate,
      agentVersionId: null,
    }).success,
    false,
  );
});

test("funded stored payload still rejects a model action without funding", () => {
  const result = jobAssignmentPayloadSchema.safeParse({
    ...validPayload("rpi.design"),
    billing: null,
    installationReservationId: null,
  });
  assert(!result.success);
  assertEquals(result.error.issues.map((issue) => issue.path[0]), [
    "billing",
    "installationReservationId",
  ]);
});

test("unknown action fails the registered action guard", () => {
  const result = assignmentSchema.safeParse({
    ...validAssignment("quality.check"),
    action: "unregistered.action",
  });
  const actionIssues = issues(result).filter((issue) =>
    issue.path.length === 1 && issue.path[0] === "action"
  );
  assertEquals(actionIssues.length, 1);
  assertEquals(actionIssues[0]?.code, "invalid_value");
});

test("registered action rejects another action's complete canonical input", () => {
  const result = assignmentSchema.safeParse({
    ...validAssignment("rpi.design"),
    input: validAssignment("quality.check").input,
  });
  assertEquals(issues(result), [
    {
      code: "custom",
      path: ["input"],
      message: "input does not match the registered action schema",
    },
  ]);
});

test("nonmodel registered action permits null model-only assignment fields", () => {
  const assignment = {
    ...validAssignment("quality.check"),
    agentVersionId: null,
    billing: null,
    installationReservationId: null,
  };
  assertEquals(assignmentSchema.safeParse(assignment).success, true);
});

function payloadIssues(
  result: ReturnType<typeof jobAssignmentPayloadSchema.safeParse>,
) {
  assert(!result.success);
  return result.error.issues;
}

test("model-shaped stored assignment payload passes schema-only validation", () => {
  assertEquals(
    jobAssignmentPayloadSchema.safeParse(validPayload("rpi.design")).success,
    true,
  );
});

for (
  const field of [
    "agentVersionId",
    "billing",
    "installationReservationId",
  ] as const
) {
  test(`stored model payload structurally rejects omitted ${field}`, () => {
    const candidate = validPayload("rpi.design");
    delete candidate[field];
    assertEquals(
      payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)).map(
        (issue) => issue.path,
      ),
      [[field]],
    );
  });

  test(`stored model payload rejects null ${field}`, () => {
    const candidate = { ...validPayload("rpi.design"), [field]: null };
    assertEquals(
      payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)),
      [
        {
          code: "custom",
          path: [field],
          message: `${field} is required for model actions`,
        },
      ],
    );
  });
}

test("stored payload rejects another registered action's input", () => {
  const candidate = {
    ...validPayload("rpi.design"),
    input: validPayload("quality.check").input,
  };
  assertEquals(payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)), [
    {
      code: "custom",
      path: ["input"],
      message: "input does not match the registered action schema",
    },
  ]);
});

test("stored nonmodel payload permits null model-only fields", () => {
  const candidate = {
    ...validPayload("quality.check"),
    agentVersionId: null,
    billing: null,
    installationReservationId: null,
  };
  assertEquals(jobAssignmentPayloadSchema.safeParse(candidate).success, true);
});

test("stored payload rejects an unknown action", () => {
  const candidate = {
    ...validPayload("quality.check"),
    action: "unregistered.action",
  };
  assertEquals(
    payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)).map(
      (issue) => issue.path,
    ),
    [["action"]],
  );
});

test("stored payload rejects an extraneous field", () => {
  const candidate = { ...validPayload("quality.check"), extraneous: true };
  assert(
    payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)).some(
      (issue) => issue.code === "unrecognized_keys",
    ),
  );
});

for (
  const field of [
    "jobId",
    "attemptId",
    "workerHostId",
    "leaseToken",
    "fence",
    "leaseExpiresAt",
    "workerSessionId",
    "workerSessionGeneration",
    "leaseDurationSeconds",
    "serverTime",
    "sealedCredentialOperation",
  ] as const
) {
  test(`stored payload rejects runtime field ${field}`, () => {
    const candidate = { ...validPayload("quality.check"), [field]: null };
    assert(
      payloadIssues(jobAssignmentPayloadSchema.safeParse(candidate)).some(
        (issue) => issue.code === "unrecognized_keys",
      ),
    );
  });
}
