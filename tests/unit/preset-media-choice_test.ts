import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError, toProblem } from "../../packages/contracts/src/http.ts";
import { workflowPresetById } from "../../packages/contracts/src/workflow-presets.ts";
import {
  bindPresetMedia,
  findMediaConnection,
  readMediaChoice,
} from "../../apps/server/src/modules/work/preset-media.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const videoPreset = workflowPresetById("video-factory")!;
const organizationId = "0b9f6f0e-1c1a-4c55-9a43-3f1c8e2b7a10";
const studio = { id: "5d1e4a52-7b8c-4f0e-9d3a-1a2b3c4d5e6f", label: "Studio" };
const backup = { id: "9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4", label: "Backup" };
const videoTools = ["generate_clip", "render", "voiceover"];

function offering(
  rows: readonly { id: string; label: string; usable?: boolean }[],
) {
  const seen: unknown[][] = [];
  const transaction = {
    query: (_text: string, params: unknown[]) => {
      seen.push(params);
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as PgTransactionClient;
  return { transaction, seen };
}

async function refusalOf(rows: readonly { id: string; label: string }[]) {
  const { transaction } = offering(rows);
  const error = await assertRejects(
    () =>
      bindPresetMedia(transaction, {
        organizationId,
        principalId: crypto.randomUUID(),
        workflowId: crypto.randomUUID(),
        workflowVersionId: crypto.randomUUID(),
        preset: videoPreset,
      }),
    StandardError,
  );
  return toProblem(error, {
    requestId: "request",
    traceId: "trace",
    publicBaseUrl: "https://bakery.example.com",
  });
}

const toolIssues = videoTools.map((tool) => ({
  path: ["mediaTools", tool],
  message: `A media connection must offer the tool ${tool}`,
  code: "media_tool_required",
}));

test("a named media connection settles a choice between two that offer the tools", async () => {
  const { transaction, seen } = offering([backup, studio]);
  assertEquals(
    await findMediaConnection(
      transaction,
      organizationId,
      videoPreset,
      studio.id,
    ),
    { connectionId: studio.id },
  );
  assertEquals(seen[0]![0], organizationId);
});

test("a named media connection the organization does not offer with every tool is refused", async () => {
  const { transaction } = offering([studio]);
  assertEquals(
    await findMediaConnection(
      transaction,
      organizationId,
      videoPreset,
      backup.id,
    ),
    {
      problem: "media_connection_unusable",
      tools: videoTools,
      candidates: [studio],
    },
  );
});

test("an ambiguous media refusal names the required tools and both candidates", async () => {
  const problem = await refusalOf([backup, studio]);
  assertEquals(
    [problem.status, problem.code, problem.reason],
    [409, "STATE_CONFLICT", "media_connection_ambiguous"],
  );
  assertEquals(problem.issues, [
    ...toolIssues,
    {
      path: ["mediaConnectionId", backup.id],
      message: "Backup",
      code: "media_connection_candidate",
    },
    {
      path: ["mediaConnectionId", studio.id],
      message: "Studio",
      code: "media_connection_candidate",
    },
  ]);
});

test("a missing media refusal names the required tools", async () => {
  const problem = await refusalOf([]);
  assertEquals(
    [problem.status, problem.code, problem.reason],
    [409, "STATE_CONFLICT", "media_connection_missing"],
  );
  assertEquals(problem.issues, toolIssues);
});

test("the media choice read lists the usable connections by name and counts the short ones", async () => {
  const { transaction, seen } = offering([
    { ...backup, usable: true },
    { id: crypto.randomUUID(), label: "Short", usable: false },
    { ...studio, usable: true },
  ]);
  assertEquals(
    await readMediaChoice(transaction, organizationId, videoPreset),
    {
      connections: [
        { id: backup.id, name: backup.label },
        { id: studio.id, name: studio.label },
      ],
      missingToolCount: 1,
      tools: videoTools,
      problem: "media_connection_ambiguous",
    },
  );
  assertEquals(seen[0], [
    organizationId,
    JSON.stringify(videoTools),
    videoTools,
  ]);
});

test("the media choice read names the missing problem when only short connections exist", async () => {
  const { transaction } = offering([
    { id: crypto.randomUUID(), label: "Short", usable: false },
  ]);
  assertEquals(
    await readMediaChoice(transaction, organizationId, videoPreset),
    {
      connections: [],
      missingToolCount: 1,
      tools: videoTools,
      problem: "media_connection_missing",
    },
  );
});
