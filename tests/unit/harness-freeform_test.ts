import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { WorkerRequestError } from "../../apps/worker/src/client.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import {
  FREEFORM_MAX_ANSWER_BYTES,
  freeformOutcome,
  type FreeformRoute,
  parseFreeformTimeout,
  readFreeformRequest,
  renderFreeformAnswer,
  SPEND_LIMIT_FAULT_CODE,
  statusOfStop,
} from "../../apps/worker/src/harness-freeform.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

// #528: the pure parts of a freeform session. A bound that can be read as no
// bound at all is refused, and a stop is always reported under a registered
// status.

test("a timeout is read from ISO 8601 or the short form and nothing else", () => {
  assertEquals(parseFreeformTimeout("PT90S"), 90_000);
  assertEquals(parseFreeformTimeout("PT1H30M"), 5_400_000);
  assertEquals(parseFreeformTimeout("PT5M"), 300_000);
  assertEquals(parseFreeformTimeout("90s"), 90_000);
  assertEquals(parseFreeformTimeout("30m"), 1_800_000);
  assertEquals(parseFreeformTimeout("2h"), 7_200_000);
});

test("a timeout that is zero, empty, unbounded or unreadable is refused", () => {
  for (
    const text of [
      "",
      "PT",
      "P1D",
      "0s",
      "PT0S",
      "500ms",
      "3h",
      "PT2H1S",
      "30",
      "-5s",
      "30 minutes",
    ]
  ) assertEquals(parseFreeformTimeout(text), null, text);
  for (const value of [undefined, null, 30, {}]) {
    assertEquals(parseFreeformTimeout(value), null);
  }
});

test("each stop is reported under one of the registered statuses", () => {
  assertEquals(statusOfStop(undefined), "completed");
  assertEquals(statusOfStop("timeout"), "timed_out");
  assertEquals(statusOfStop("canceled"), "canceled");
  assertEquals(statusOfStop("max_turns"), "failed");
  assertEquals(statusOfStop("max_cost"), "failed");
});

const limits = { maxTurns: 3, maxCostUsd: 2, timeoutMs: 60_000 };

test("an answer that ended on its own is published as written", () => {
  const bytes = renderFreeformAnswer({
    answer: "The answer.",
    stop: undefined,
    turns: 2,
    limits,
  });
  assertEquals(new TextDecoder().decode(bytes), "The answer.");
});

test("a stopped session says which limit stopped it before the partial answer", () => {
  const text = new TextDecoder().decode(renderFreeformAnswer({
    answer: "Half an answer.",
    stop: "max_turns",
    turns: 4,
    limits,
  }));
  assertEquals(text.includes("limit of 3 turns after 4 turns"), true);
  assertEquals(text.endsWith("Half an answer."), true);
});

const CUT_NOTE = "The answer was cut at the size limit.";
const render = (answer: string) =>
  renderFreeformAnswer({ answer, stop: undefined, turns: 1, limits });

test("an answer over the size limit is cut and says so, within the limit", () => {
  const bytes = render("x".repeat(300 * 1024));
  const text = new TextDecoder().decode(bytes);
  assertEquals(text.endsWith(CUT_NOTE), true);
  // The limit is the largest answer kept, so the note has to fit inside it.
  assertEquals(bytes.byteLength <= FREEFORM_MAX_ANSWER_BYTES, true);
});

test("an answer of exactly the size limit is kept whole, with no note", () => {
  const bytes = render("x".repeat(FREEFORM_MAX_ANSWER_BYTES));
  assertEquals(bytes.byteLength, FREEFORM_MAX_ANSWER_BYTES);
  assertEquals(new TextDecoder().decode(bytes).includes(CUT_NOTE), false);
});

test("a cut never splits a multi-byte character, wherever it falls", () => {
  // Two, three and four byte characters, with 0 to 3 bytes of padding so the
  // cut lands at every offset inside a character.
  for (const character of ["é", "日", "🙂"]) {
    for (let padding = 0; padding < 4; padding++) {
      const bytes = render(
        "x".repeat(padding) + character.repeat(FREEFORM_MAX_ANSWER_BYTES),
      );
      assertEquals(bytes.byteLength <= FREEFORM_MAX_ANSWER_BYTES, true);
      // A strict decoder throws on a split character; the replacement
      // character is what a lenient one would have written instead.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      assertEquals(text.includes("\uFFFD"), false, `${character} +${padding}`);
      assertEquals(text.endsWith(CUT_NOTE), true);
    }
  }
});

const route: FreeformRoute = {
  seat: "reviewer",
  handsTo: ["writer", "done", "escalate"],
  fromSeat: "writer",
  fromSummary: "Drafted the note.",
};

const sessionInput = {
  prompt: "Check the note.",
  maxTurns: 3,
  timeout: "5m",
  maxCostUsd: 1,
  allowedTools: [],
};

const visit = (input: unknown): JobAssignment =>
  ({
    action: "agent.freeform",
    input,
    agentSessionId: "00000000-0000-4000-8000-000000000001",
    jobId: "job-1",
    fence: 1,
  }) as unknown as JobAssignment;

const requestOf = (input: unknown) => {
  const request = readFreeformRequest(visit(input), {
    prefix: "CLAUDE_HARNESS",
    title: "Claude harness",
  });
  assert("prompt" in request, JSON.stringify(request));
  return request;
};

test("a team visit's prompt carries the task, the last handoff, the seat, its paths and the step notes", () => {
  const request = requestOf({
    ...sessionInput,
    route,
    stepNotes: ["Mind the dates."],
  });
  assertEquals(request.route, route);
  assertEquals(
    request.prompt,
    [
      "Check the note.",
      "",
      '"writer" handed this work to you:',
      "Drafted the note.",
      "",
      'You are the "reviewer" seat of a team. Hand the work on by ending your answer with this block, filled in, and write nothing after it:',
      "```handoff",
      '{"to": "<name>", "summary": "<what you did and what the next seat should know>"}',
      "```",
      "<name> is one of: writer, done, escalate. The summary is 1 to 1200 characters.",
      "",
      "Notes left for this step before it started:",
      "- Mind the dates.",
    ].join("\n"),
  );
});

test("the first visit names no sender, and a session outside a team keeps its prompt as written", () => {
  const first = requestOf({
    ...sessionInput,
    route: { seat: "writer", handsTo: ["reviewer", "escalate"] },
  });
  assertEquals(first.prompt.includes("handed this work to you"), false);
  const plain = requestOf(sessionInput);
  assertEquals(plain.prompt, "Check the note.");
  assertEquals(plain.route, undefined);
});

const block = (value: string) => `\`\`\`handoff\n${value}\n\`\`\``;
const named = (to: string, summary = "Checked.") =>
  block(JSON.stringify({ to, summary }));

const finish = (
  answer: string,
  options: {
    route?: FreeformRoute;
    stop?: "max_turns" | "max_cost" | "timeout" | "canceled";
    refusal?: WorkerRequestError;
  } = { route },
): Promise<ExecutionOutcome> =>
  freeformOutcome({
    assignment: visit(sessionInput),
    publish: async (request) => {
      if (options.refusal !== undefined) throw options.refusal;
      return {
        artifactId: "22222222-2222-4222-8222-222222222222",
        versionId: "33333333-3333-4333-8333-333333333333",
        sha256: await sha256Hex(request.bytes),
      };
    },
    signal: new AbortController().signal,
    bytes: new TextEncoder().encode(answer),
    answer,
    route: options.route,
    stop: options.stop,
    limits: { maxTurns: 3, maxCostUsd: 1, timeoutMs: 60_000 },
    source: "claude-harness",
  });

const faultOf = (outcome: ExecutionOutcome) => {
  assert(outcome.status === "failed", JSON.stringify(outcome));
  return (outcome as unknown as {
    fault: { code: string; retryable: boolean; detail: string };
  }).fault;
};

const unprocessable = (kindRefusal?: string) =>
  new WorkerRequestError("UNPROCESSABLE", 422, false, undefined, {
    serverProblem: true,
    kindRefusal,
  });

test("only a document kind's refusal reads as a refused document", async () => {
  const other = faultOf(await finish("Answer", { refusal: unprocessable() }));
  assertEquals(other.code, "FREEFORM_PUBLISH_FAILED");
  assertEquals(other.retryable, true);
  const reason =
    'The document kind "draft" refused it under its maxLength rule.';
  const refused = faultOf(
    await finish("Answer", { refusal: unprocessable(reason) }),
  );
  assertEquals(refused.code, "FREEFORM_DOCUMENT_REFUSED");
  assertEquals(refused.retryable, true);
  assertStringIncludes(refused.detail, reason);
});

test("a description whose evidence the server refuses reads as a refused document", async () => {
  const reason =
    "description_claims_pass_without_result: the unit tests did not pass.";
  const refused = faultOf(
    await finish("Answer", { refusal: unprocessable(reason) }),
  );
  assertEquals(refused.code, "FREEFORM_DOCUMENT_REFUSED");
  assertStringIncludes(refused.detail, reason);
});

const handoffIn = (outcome: ExecutionOutcome) => {
  assert(outcome.status === "completed", JSON.stringify(outcome));
  return (outcome.result as { handoff?: unknown }).handoff;
};

test("a visit hands the work on with the last handoff block it wrote", async () => {
  const answer = [
    "The block looks like this:",
    named("writer", "An example."),
    "My answer:",
    named("done", "The dates are right."),
  ].join("\n\n");
  assertEquals(handoffIn(await finish(answer)), {
    to: "done",
    summary: "The dates are right.",
  });
});

test("a visit with no usable handoff is a retryable fault", async () => {
  const unusable = [
    "No block at all.",
    block("{to: done}"),
    named("publisher"),
    named("done", ""),
    `${named("done")}\n\n${named("publisher")}`,
  ];
  for (const answer of unusable) {
    const outcome = await finish(answer);
    assert(outcome.status === "failed", answer);
    const { fault } = outcome as unknown as {
      fault: { code: string; retryable: boolean };
    };
    assertEquals([fault.code, fault.retryable], [
      "FREEFORM_HANDOFF_INVALID",
      true,
    ], answer);
  }
});

test("a visit that finished its handoff block before a limit stopped it still hands on", async () => {
  for (const stop of ["max_turns", "max_cost", "timeout"] as const) {
    assertEquals(handoffIn(await finish(named("done"), { route, stop })), {
      to: "done",
      summary: "Checked.",
    });
  }
});

test("a visit stopped by a limit before it handed on fails once and names the limit", async () => {
  const limits = {
    max_turns: "its limit of 3 turns",
    max_cost: "its limit of 1 USD",
    timeout: "its limit of 1 minute",
  } as const;
  for (const [stop, named] of Object.entries(limits)) {
    const fault = faultOf(
      await finish("Still working.", {
        route: { ...route, seat: "lead_reviewer" },
        stop: stop as keyof typeof limits,
      }),
    );
    assertEquals([fault.code, fault.retryable], [
      "FREEFORM_HANDOFF_CAPPED",
      false,
    ]);
    assert(
      fault.detail.startsWith(
        `Bakery stopped the Lead reviewer seat: it reached ${named} before handing the work on. Raise the seat's limit, then start a new run.`,
      ),
      fault.detail,
    );
  }
});

test("a step stopped at its spend limit fails, says so, and keeps what it wrote", async () => {
  const fault = faultOf(
    await finish("Half a comparison.", { stop: "max_cost" }),
  );
  assertEquals([fault.code, fault.retryable], [SPEND_LIMIT_FAULT_CODE, false]);
  assert(
    fault.detail.startsWith(
      "Bakery stopped this step at the spend limit: it reached its limit of 1 USD.",
    ),
    fault.detail,
  );
  assertStringIncludes(
    fault.detail,
    "kept in artifact 22222222-2222-4222-8222-222222222222",
  );
});

test("a step stopped by a limit other than spend still reports the stop as its status", async () => {
  for (
    const [stop, status] of [
      ["max_turns", "failed"],
      ["timeout", "timed_out"],
    ] as const
  ) {
    const outcome = await finish("Partial.", { stop });
    assert(outcome.status === "completed", JSON.stringify(outcome));
    assertEquals((outcome.result as { status: string }).status, status);
  }
});

test("a team that handles stuck seats names why the turn stopped and does not retry the job", async () => {
  const judged = { ...route, ifStuck: "extra_turn" as const };
  for (
    const [answer, stop, code] of [
      ["No block at all.", undefined, "FREEFORM_HANDOFF_MISSING"],
      [block("{to: done}"), undefined, "FREEFORM_HANDOFF_UNREADABLE"],
      [named("publisher"), undefined, "FREEFORM_HANDOFF_OFF_PATH"],
      ["Still working.", "max_turns", "FREEFORM_HANDOFF_CAPPED_TURNS"],
      ["Still working.", "max_cost", "FREEFORM_HANDOFF_CAPPED_COST"],
      ["Still working.", "timeout", "FREEFORM_HANDOFF_CAPPED_TIME"],
    ] as const
  ) {
    const fault = faultOf(await finish(answer, { route: judged, stop }));
    assertEquals([fault.code, fault.retryable], [code, false], answer);
    assert(!fault.detail.includes("start a new run"), fault.detail);
  }
  const canceled = faultOf(
    await finish(named("done"), { route: judged, stop: "canceled" }),
  );
  assertEquals([canceled.code, canceled.retryable], [
    "FREEFORM_HANDOFF_INVALID",
    true,
  ]);
});

test("an extra turn is told that the last one stopped and why", () => {
  const request = requestOf({
    ...sessionInput,
    route: {
      seat: "writer",
      handsTo: ["done"],
      ifStuck: "fail",
      extraTurnAfter: "missing",
    },
  });
  assertStringIncludes(request.prompt, "Your last turn was stopped:");
  assertStringIncludes(request.prompt, "This is one more turn.");
});

test("a time limit is said in the largest unit it fills", () => {
  const said = (timeoutMs: number) =>
    new TextDecoder().decode(renderFreeformAnswer({
      answer: "",
      stop: "timeout",
      turns: 1,
      limits: { ...limits, timeoutMs },
    }));
  for (
    const [timeoutMs, words] of [
      [300_000, "limit of 5 minutes"],
      [5_400_000, "limit of 90 minutes"],
      [3_600_000, "limit of 1 hour"],
      [90_000, "limit of 90 seconds"],
      [1_500, "limit of 1500 milliseconds"],
    ] as const
  ) assertStringIncludes(said(timeoutMs), words);
});

test("a canceled visit hands nothing on", async () => {
  const fault = faultOf(
    await finish(named("done"), { route, stop: "canceled" }),
  );
  assertEquals(fault.code, "FREEFORM_HANDOFF_INVALID");
});

test("a deciding visit is told that it has to pick how the team ends", () => {
  const request = requestOf({
    ...sessionInput,
    route: { seat: "lead", handsTo: ["done", "dropped"], deciding: true },
  });
  assert(request.prompt.includes("you decide how this ends"), request.prompt);
  assert(request.prompt.includes("one of: done, dropped."), request.prompt);
});

test("a visit the gates sent the work to is told which handoff was held back", () => {
  const request = requestOf({
    ...sessionInput,
    route: {
      seat: "qa",
      handsTo: ["done", "writer", "escalate"],
      gatedFor: "done",
      fromSeat: "writer",
      fromSummary: "All finished.",
    },
  });
  assert(
    request.prompt.includes(
      '"writer" tried to hand this work to "done", which only opens once you have had your turn:\nAll finished.',
    ),
    request.prompt,
  );
});

test("a deciding visit reached by two seats passing back and forth is told which handoff was refused", () => {
  const request = requestOf({
    ...sessionInput,
    route: {
      seat: "lead",
      handsTo: ["done"],
      deciding: true,
      pingPongWith: "writer",
      fromSeat: "reviewer",
      fromSummary: "Still not agreed.",
    },
  });
  assert(
    request.prompt.includes(
      '"reviewer" tried to hand this work to "writer":\nStill not agreed.',
    ),
    request.prompt,
  );
  assert(
    request.prompt.includes(
      "Those two seats have passed the work between them as often as the team allows, so you decide how this ends.",
    ),
    request.prompt,
  );
  assert(!request.prompt.includes("used all its handoffs"), request.prompt);
});

test("a session outside a team reports no handoff, whatever it wrote", async () => {
  assertEquals(handoffIn(await finish(named("done"), {})), undefined);
});

test("the note a person left with Request changes reaches the session's prompt (#442)", () => {
  const asked = requestOf({
    ...sessionInput,
    feedback: "Cut the second scene shorter.",
  });
  assertStringIncludes(asked.prompt, "Check the note.");
  assertStringIncludes(
    asked.prompt,
    "What the person asked to change:\nCut the second scene shorter.",
  );
  for (const feedback of [null, "  "]) {
    assertEquals(
      requestOf({ ...sessionInput, feedback }).prompt,
      "Check the note.",
    );
  }
});

const subjectHeadOf = async (input: unknown): Promise<unknown> => {
  let published: Record<string, unknown> = {};
  await freeformOutcome({
    assignment: visit(input),
    publish: async (request) => {
      published = request as unknown as Record<string, unknown>;
      return {
        artifactId: "22222222-2222-4222-8222-222222222222",
        versionId: "33333333-3333-4333-8333-333333333333",
        sha256: await sha256Hex(request.bytes),
      };
    },
    signal: new AbortController().signal,
    bytes: new TextEncoder().encode("Answer"),
    answer: "Answer",
    route: undefined,
    stop: undefined,
    limits: { maxTurns: 3, maxCostUsd: 1, timeoutMs: 60_000 },
    source: "claude-harness",
  });
  return published.subjectHeadSha;
};

test("a document read from a checkout is stamped with the commit it judged", async () => {
  const revision = "0123456789abcdef0123456789abcdef01234567";
  const repositoryId = "44444444-4444-4444-8444-444444444444";
  assertEquals(
    await subjectHeadOf({ ...sessionInput, repositoryId, revision }),
    revision,
  );
  assertEquals(await subjectHeadOf(sessionInput), undefined);
  assertEquals(
    await subjectHeadOf({ ...sessionInput, revision }),
    undefined,
  );
  assertEquals(
    await subjectHeadOf({ ...sessionInput, repositoryId, revision: "main" }),
    undefined,
  );
});
