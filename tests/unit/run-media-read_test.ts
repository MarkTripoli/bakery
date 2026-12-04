import { assertEquals } from "@std/assert";
import {
  WORKFLOW_PRESETS,
  workflowPresetById,
  type WorkflowPresetDefinition,
} from "../../packages/contracts/src/workflow-presets.ts";
import {
  chargedToolCostMicroUsd,
  reportedToolCostMicroUsd,
  toolCallReportedMicroUsd,
} from "../../apps/server/src/modules/work/budget.ts";
import {
  clipDurationMs,
  CREDENTIAL_REVOKED_SCENE_REASON,
  mediaReadFor,
  mediaStages,
  plainReason,
  repeatedItems,
  sceneRows,
  sceneState,
  stoppedAtCap,
  storyboardTitles,
} from "../../apps/server/src/modules/work/run-media-read.ts";
import {
  mcpCallFailed,
  refusedByProvider,
  settleToolCallFailure,
  TOOL_CALL_FAILURES,
  toolCallEffectFailed,
  toolCallFailed,
} from "../../apps/server/src/modules/tool-call/tool-call-step.ts";
import { MCP_TOOL_CALL_FAILURES } from "../../apps/server/src/modules/mcp/tool-transport.ts";

const videoPreset = workflowPresetById("video-factory")!;

const imagePreset: WorkflowPresetDefinition = {
  ...videoPreset,
  slug: "preset:image-factory",
  spec: {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "image-factory",
    description: "Turn a brief into approved images.",
    inputs: {},
    steps: [],
  },
  media: {
    stages: ["prompt", "variants", "approve"],
    stepStages: {
      prompt: "prompt",
      prompt_review: "prompt",
      variants: "variants",
      image: "variants",
      upscale: "variants",
      approve: "approve",
    },
    repeated: { group: "variants", step: "image" },
    recutLimit: null,
  },
};

const presets = [...WORKFLOW_PRESETS, imagePreset];

Deno.test("a non-video preset that declares stages is read by the same code, grouped by its own declaration (#442)", () => {
  const media = mediaReadFor("image-factory", presets);
  assertEquals(media, imagePreset.media);
  const steps = [
    { step_key: "prompt", status: "completed" },
    { step_key: "prompt_review", status: "completed" },
    { step_key: "variants", status: "running" },
    { step_key: "variants@2.image", status: "running" },
    { step_key: "variants@1.image", status: "completed" },
    { step_key: "variants@10.image", status: "pending" },
    { step_key: "variants@x.image", status: "completed" },
    { step_key: "scenes@1.clip", status: "failed" },
    { step_key: "script", status: "failed" },
  ];
  assertEquals(mediaStages(media!, steps, false), [
    { key: "prompt", state: "done" },
    { key: "variants", state: "running" },
    { key: "approve", state: "waiting" },
  ]);
  assertEquals(
    repeatedItems(media!, steps).map((item) => [item.number, item.step.status]),
    [[1, "completed"], [2, "running"], [10, "pending"]],
  );
});

Deno.test("the video preset still reads its six stages and its scene clips (#442)", () => {
  const media = mediaReadFor("video-factory", presets)!;
  const steps = [
    { step_key: "script", status: "completed" },
    { step_key: "storyboard", status: "completed" },
    { step_key: "scenes@1.clip", status: "completed" },
    { step_key: "voiceover", status: "failed" },
  ];
  assertEquals(mediaStages(media, steps, true).map((stage) => stage.state), [
    "done",
    "done",
    "done",
    "failed",
    "skipped",
    "skipped",
  ]);
  assertEquals(repeatedItems(media, steps).map((item) => item.number), [1]);
});

Deno.test("a run whose preset declares no stages, or that no preset made, has no media read (#442)", () => {
  assertEquals(mediaReadFor("content-factory", presets), null);
  assertEquals(mediaReadFor("someone-elses-workflow", presets), null);
  assertEquals(mediaReadFor(null, presets), null);
});

const videoMedia = mediaReadFor("video-factory")!;
const stageOf = (
  steps: readonly { step_key: string; status: string }[],
  key: string,
) =>
  mediaStages(videoMedia, steps, false).find((stage) => stage.key === key)
    ?.state;

Deno.test("a clip out at the provider reads as rendering and holds the strip on Scenes (#442)", () => {
  assertEquals(sceneState("pending"), "rendering");
  assertEquals(sceneState("queued"), "rendering");
  const steps = [
    { step_key: "storyboard", status: "completed" },
    { step_key: "scenes", status: "pending" },
    { step_key: "scenes@1.clip", status: "pending" },
  ];
  assertEquals(stageOf(steps, "storyboard"), "done");
  assertEquals(stageOf(steps, "scenes"), "running");
});

Deno.test("voiceover and render in progress read as the Cut stage (#442)", () => {
  const steps = [
    { step_key: "scenes", status: "completed" },
    { step_key: "scenes@1.clip", status: "completed" },
    { step_key: "voiceover", status: "pending" },
  ];
  assertEquals(stageOf(steps, "scenes"), "done");
  assertEquals(stageOf(steps, "cut"), "running");
});

Deno.test("a re-cut in progress reads as the Cut stage before Approve (#442)", () => {
  const steps = [
    { step_key: "render", status: "completed" },
    { step_key: "approve", status: "completed" },
    { step_key: "recut", status: "pending" },
    { step_key: "recut@1.edit", status: "pending" },
  ];
  assertEquals(stageOf(steps, "cut"), "running");
  assertEquals(stageOf(steps, "approve"), "done");
});

Deno.test("every storyboard scene has a row, waiting until its clip starts (#442)", () => {
  const step = { step_key: "scenes@1.clip", status: "completed", total: 3 };
  const rows = sceneRows([{ number: 1, step }], (row) => row.total);
  assertEquals(rows.map((row) => [row.number, row.step?.status ?? null]), [
    [1, "completed"],
    [2, null],
    [3, null],
  ]);
});

Deno.test("a run is stopped at the cap only when it ended on a cap refusal (#442)", () => {
  const capped = [{ error: { code: "BUDGET_CAP_EXCEEDED", message: "x" } }];
  assertEquals(stoppedAtCap(true, capped), true);
  assertEquals(stoppedAtCap(false, capped), false);
  assertEquals(stoppedAtCap(true, [{ error: null }]), false);
  assertEquals(
    stoppedAtCap(true, [{ error: { code: "TOOL_CALL_EFFECT_FAILED" } }]),
    false,
  );
});

Deno.test("a scene's clip length is the probed video's when the clip step saved one, else what the provider reported (#442)", () => {
  const reported = { result: { clip: "clip-1", durationMs: 4000 } };
  assertEquals(
    clipDurationMs({ output: reported, clip_duration_ms: "6000" }),
    6000,
  );
  assertEquals(
    clipDurationMs({ output: reported, clip_duration_ms: null }),
    4000,
  );
  assertEquals(clipDurationMs({ output: {}, clip_duration_ms: null }), null);
});

Deno.test("a tool's settled cost is the cost the provider reported in its answer (#442)", () => {
  assertEquals(
    reportedToolCostMicroUsd({
      result: { state: "succeeded", result: { costUsd: 0.4 } },
    }),
    400000n,
  );
  assertEquals(reportedToolCostMicroUsd({ costUsd: 0 }), 0n);
  assertEquals(reportedToolCostMicroUsd({ costUsd: -1 }), null);
  assertEquals(reportedToolCostMicroUsd({ costUsd: "0.4" }), null);
  assertEquals(reportedToolCostMicroUsd({ result: { clip: "clip-1" } }), null);
});

const hold = 1_000_000n;

Deno.test("a tool call with no reported cost is charged the full hold", () => {
  const reported = toolCallReportedMicroUsd({
    kind: "completed",
    output: { clip: "clip-1" },
  });
  assertEquals(reported, null);
  assertEquals(chargedToolCostMicroUsd(hold, reported), hold);
  assertEquals(
    chargedToolCostMicroUsd(
      hold,
      toolCallReportedMicroUsd({ kind: "needs_human" }),
    ),
    hold,
  );
});

Deno.test("an invalid reported cost is charged the full hold", () => {
  for (const costUsd of [-0.2, Number.NaN, Number.POSITIVE_INFINITY, "0.4"]) {
    const reported = toolCallReportedMicroUsd({
      kind: "completed",
      output: { costUsd },
    });
    assertEquals(chargedToolCostMicroUsd(hold, reported), hold);
  }
  assertEquals(chargedToolCostMicroUsd(hold, -5n), hold);
});

Deno.test("a reported cost over the hold is charged the hold", () => {
  const reported = toolCallReportedMicroUsd({
    kind: "completed",
    output: { costUsd: 2.5 },
  });
  assertEquals(reported, 2_500_000n);
  assertEquals(chargedToolCostMicroUsd(hold, reported), hold);
});

Deno.test("a reported cost under the hold is charged and the rest released", () => {
  const reported = toolCallReportedMicroUsd({
    kind: "completed",
    output: { result: { costUsd: 0.4 } },
  });
  const charged = chargedToolCostMicroUsd(hold, reported);
  assertEquals(charged, 400_000n);
  assertEquals(hold - charged, 600_000n);
});

Deno.test("an absurd reported cost is clamped to the hold and never throws", () => {
  for (const costUsd of [250_000_000, 1e300, Number.MAX_VALUE]) {
    const reported = toolCallReportedMicroUsd({
      kind: "completed",
      output: { costUsd },
    });
    assertEquals(chargedToolCostMicroUsd(hold, reported), hold);
  }
});

Deno.test("an unstarted scene is named from the storyboard (#442)", () => {
  assertEquals(
    storyboardTitles([
      { step_key: "script", document_phases: null },
      {
        step_key: "storyboard",
        document_phases: [
          { number: 1, total: 2, title: "The dashboard" },
          { number: 2, total: 2, title: "The upload resumes" },
        ],
      },
    ]),
    ["The dashboard", "The upload resumes"],
  );
  assertEquals(storyboardTitles([]), []);
});

Deno.test("a scene's reason carries no internal codes (#442)", () => {
  assertEquals(
    plainReason("The MCP server did not take the write (async_poll_invalid)."),
    "The MCP server did not take the write.",
  );
  assertEquals(
    plainReason(
      "TOOL_CALL_EFFECT_FAILED: The provider did not accept the write.",
    ),
    "The provider did not accept the write.",
  );
  assertEquals(
    plainReason("The provider rejected the prompt."),
    "The provider rejected the prompt.",
  );
  assertEquals(plainReason("retry_exhausted"), null);
  assertEquals(
    plainReason("Invalid value for aspect_ratio"),
    "Invalid value for aspect_ratio",
  );
  assertEquals(
    plainReason(
      "The tool render_video rejected the edits (provider_rejected).",
    ),
    "The tool render_video rejected the edits.",
  );
  assertEquals(
    plainReason("PROVIDER_FAILED: The tool render_video timed out"),
    "The tool render_video timed out",
  );
  assertEquals(
    plainReason("Missing required field (aspect_ratio)."),
    "Missing required field (aspect_ratio).",
  );
  assertEquals(
    plainReason("The clip needs a value (clip_length)"),
    "The clip needs a value (clip_length)",
  );
  assertEquals(
    plainReason("The render stopped (TOOL_CALL_MCP_TIMEOUT)."),
    "The render stopped.",
  );
  assertEquals(
    plainReason("The service refused the call (SOME_UPSTREAM_CODE)."),
    "The service refused the call.",
  );
  assertEquals(plainReason("aspect_ratio"), "aspect_ratio");
  assertEquals(plainReason("provider_not_sent"), null);
});

const chargedFor = (result: Parameters<typeof toolCallReportedMicroUsd>[0]) =>
  chargedToolCostMicroUsd(hold, toolCallReportedMicroUsd(result));

Deno.test("every tool call failure frees the hold only when the step's send flag is unset", () => {
  const failures = [
    ...TOOL_CALL_FAILURES.flatMap((failure) => [
      toolCallFailed(failure, "Refused."),
      toolCallFailed(failure, "Refused.", "connection_revoked"),
    ]),
    ...MCP_TOOL_CALL_FAILURES.map((reason) => mcpCallFailed(reason)),
    toolCallEffectFailed("Failed."),
  ];
  assertEquals(
    failures.length,
    TOOL_CALL_FAILURES.length * 2 + MCP_TOOL_CALL_FAILURES.length + 1,
  );
  for (const failure of failures) {
    const code = failure.kind === "failed" ? failure.code : "not failed";
    assertEquals(chargedFor(failure), hold, code);
    assertEquals(chargedFor(settleToolCallFailure(failure, false)), 0n, code);
    assertEquals(chargedFor(settleToolCallFailure(failure, true)), hold, code);
  }
  for (const reason of MCP_TOOL_CALL_FAILURES) {
    const result = mcpCallFailed(reason);
    assertEquals(
      result.kind === "failed" ? result.code : null,
      "TOOL_CALL_MCP_" + reason.toUpperCase(),
    );
  }
  assertEquals(
    toolCallFailed("TOOL_CALL_MCP_REFUSED", "Refused.", "connection_revoked"),
    {
      kind: "failed",
      code: "TOOL_CALL_MCP_REFUSED_CONNECTION_REVOKED",
      message: "Refused.",
    },
  );
  assertEquals(
    settleToolCallFailure({ kind: "pending" }, false),
    { kind: "pending" },
  );
});

Deno.test("a revoked credential is named in plain words on the scene (#442)", () => {
  assertEquals(
    CREDENTIAL_REVOKED_SCENE_REASON,
    "The media connection's credential was revoked, so this scene was not sent.",
  );
});

Deno.test("after a send a definite refusal charges its reported cost or nothing, an uncertain end the hold", () => {
  const refused = toolCallEffectFailed("Refused.");
  const sent = (result: Parameters<typeof toolCallReportedMicroUsd>[0]) =>
    chargedFor(settleToolCallFailure(result as never, true));
  const unsent = (result: Parameters<typeof toolCallReportedMicroUsd>[0]) =>
    chargedFor(settleToolCallFailure(result as never, false));
  const rows: [
    string,
    Parameters<typeof toolCallReportedMicroUsd>[0],
    bigint,
  ][] = [
    ["422 with no cost", refusedByProvider(refused, null), 0n],
    ["422 with a cost", refusedByProvider(refused, { costUsd: 0.04 }), 40_000n],
    [
      "422 with a cost over the hold",
      refusedByProvider(refused, { costUsd: 9 }),
      hold,
    ],
    [
      "422 with an invalid cost",
      refusedByProvider(refused, { costUsd: -1 }),
      0n,
    ],
    [
      "tool error with a cost",
      refusedByProvider(mcpCallFailed("tool_failed"), { costUsd: null }),
      0n,
    ],
    ["timeout", mcpCallFailed("timeout"), hold],
    ["5xx", mcpCallFailed("http_status"), hold],
    ["dropped connection", mcpCallFailed("network_error"), hold],
    ["poll lost", toolCallEffectFailed("Lost."), hold],
  ];
  for (const [name, result, charged] of rows) {
    assertEquals(sent(result), charged, name);
    assertEquals(unsent(result), 0n, name + " before send");
  }
  assertEquals(
    chargedFor({ kind: "completed", output: { costUsd: 0.3 } }),
    300_000n,
  );
  assertEquals(chargedFor({ kind: "completed", output: { costUsd: 2 } }), hold);
  assertEquals(chargedFor({ kind: "completed", output: {} }), hold);
  assertEquals(
    chargedFor({ kind: "completed", output: { costUsd: "x" } }),
    hold,
  );
});
