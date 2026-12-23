import { test } from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { WorkerArtifactPublishRequest } from "../../apps/worker/src/client.ts";
import type { ExecutionOutcome } from "../../apps/worker/src/executor.ts";
import {
  collectFreeformFiles,
  freeformFileAccess,
  type FreeformFile,
  freeformFilesPrompt,
  isFreeformFileFault,
  redactFreeformFiles,
  redactFreeformText,
} from "../../apps/worker/src/freeform-files.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import {
  freeformOutcome,
  freeformTools,
  type FreeformRequest,
} from "../../apps/worker/src/harness-freeform.ts";
import { CODEX_FREEFORM_TOOLS } from "../../apps/worker/src/codex-harness.ts";
import {
  type BrowserRunner,
  type MockRender,
  renderMockTool,
} from "../../apps/worker/src/mock-render.ts";
import { PI_FREEFORM_TOOL_NAMES } from "../../apps/worker/src/pi-harness.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";
import { DESIGN_FILE_LIMITS } from "../../packages/contracts/src/design-files.ts";

type Published = Omit<
  WorkerArtifactPublishRequest,
  | "leaseToken"
  | "fence"
  | "workerSessionId"
  | "workerSessionGeneration"
  | "signal"
>;

const MIB = 1024 * 1024;

const assignment = {
  jobId: "11111111-1111-4111-8111-111111111111",
  fence: "7",
  agentSessionId: "22222222-2222-4222-8222-222222222222",
  input: {},
} as unknown as JobAssignment;

async function outFolder(
  files: Readonly<Record<string, string | Uint8Array>>,
): Promise<{ root: string; outDir: string; done: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "bakery-freeform-files-"));
  const outDir = join(root, "work", "out");
  await mkdir(outDir, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(outDir, path, ".."), { recursive: true });
    await writeFile(join(outDir, path), content);
  }
  return {
    root,
    outDir,
    done: () => rm(root, { recursive: true, force: true }),
  };
}

function fault(value: readonly FreeformFile[] | ExecutionOutcome) {
  assert(isFreeformFileFault(value), "a fault was returned");
  if (value.status !== "failed") throw new Error("unreachable");
  return value.fault as { code: string; detail: string; retryable: boolean };
}

function files(value: readonly FreeformFile[] | ExecutionOutcome) {
  if (isFreeformFileFault(value)) {
    throw new Error(`unexpected fault ${JSON.stringify(value)}`);
  }
  return value;
}

function recordingPublish(published: Published[]) {
  return async (request: Published) => {
    published.push(request);
    return {
      artifactId: crypto.randomUUID(),
      versionId: crypto.randomUUID(),
      sha256: await sha256Hex(request.bytes),
    };
  };
}

function outcomeOf(
  collected: readonly FreeformFile[],
  publish: (request: Published) => Promise<{
    artifactId: string;
    versionId: string;
    sha256: string;
  }>,
) {
  return freeformOutcome({
    assignment,
    publish,
    signal: new AbortController().signal,
    bytes: new TextEncoder().encode("The design is in out/."),
    answer: "The design is in out/.",
    route: undefined,
    stop: undefined,
    limits: { maxTurns: 3, maxCostUsd: 1, timeoutMs: 60_000 },
    source: "test",
    files: collected,
  });
}

test("a step that names Write, Edit or RenderMock writes files; a read-only step does not", () => {
  assertEquals(freeformFileAccess(["Read", "Glob", "Grep"]), {
    writes: false,
    renders: false,
  });
  assertEquals(freeformFileAccess(["Read", "Write"]), {
    writes: true,
    renders: false,
  });
  assertEquals(freeformFileAccess(["edit"]), { writes: true, renders: false });
  assertEquals(freeformFileAccess(["Read", "RenderMock"]), {
    writes: true,
    renders: true,
  });
});

test("the limits are 40 files, 10 MiB each and 50 MiB per step", () => {
  assertEquals(DESIGN_FILE_LIMITS, {
    maxFiles: 40,
    maxFileBytes: 10 * MIB,
    maxStepBytes: 50 * MIB,
  });
});

test("the prompt says where out/ is and that the render tool names the PNG and returns its path", () => {
  const prompt = freeformFilesPrompt(
    "/attempt/work/out",
    { writes: true, renders: true },
    "mcp__bakery_design__render_html_to_png",
  );
  assert(prompt.includes("/attempt/work/out"), prompt);
  assert(prompt.includes("always use its absolute path"), prompt);
  assert(prompt.includes("absolute path inside /attempt/work/out"), prompt);
  assert(!prompt.includes("work directory"), prompt);
  assert(prompt.includes("<stem>-<width>x<height>-<scheme>.png"), prompt);
  assert(prompt.includes("returned path"), prompt);
  const writesOnly = freeformFilesPrompt(
    "/attempt/work/out",
    { writes: true, renders: false },
    "mcp__bakery_design__render_html_to_png",
  );
  assert(!writesOnly.includes("render_html_to_png"), writesOnly);
});

test("a files-enabled step publishes every out/ file beside its answer, with the kind its type names", async () => {
  const folder = await outFolder({
    "settings.html": "<!doctype html><title>Settings</title>",
    "shots/settings-1440x900-dark.png": new Uint8Array([137, 80, 78, 71]),
    "shots/settings-390x844-light.webp": new Uint8Array([82, 73, 70, 70]),
    "photo.JPG": new Uint8Array([255, 216, 255]),
    "spec.md": "# Settings\n",
  });
  try {
    const collected = files(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    const published: Published[] = [];
    const outcome = await outcomeOf(collected, recordingPublish(published));
    assertEquals(outcome.status, "completed");
    if (outcome.status !== "completed") throw new Error("unreachable");
    const result = outcome.result as { artifacts: unknown[] };
    assertEquals(result.artifacts.length, 6);
    assertEquals(published[0]!.artifactType, "other");
    assertEquals(published[0]!.mediaType, "text/markdown");
    const prefix = `out-${assignment.jobId}-${assignment.fence}`;
    assertEquals(
      published.slice(1).map((request) => [
        request.name,
        request.artifactType,
        request.mediaType,
        request.metadata?.designKind,
      ]),
      [
        [`${prefix}/photo.JPG`, "image", "image/jpeg", "image"],
        [`${prefix}/settings.html`, "design", "text/html", "mock"],
        [
          `${prefix}/shots/settings-1440x900-dark.png`,
          "image",
          "image/png",
          "image",
        ],
        [
          `${prefix}/shots/settings-390x844-light.webp`,
          "image",
          "image/webp",
          "image",
        ],
        [`${prefix}/spec.md`, "design", "text/markdown", "spec"],
      ],
    );
    assertEquals(
      new Set(published.map((request) => request.idempotencyKey)).size,
      published.length,
    );
  } finally {
    await folder.done();
  }
});

test("a step that wrote nothing publishes only its answer", async () => {
  const folder = await outFolder({});
  try {
    assertEquals(
      files(await collectFreeformFiles(folder.outDir, assignment)),
      [],
    );
    await rm(folder.outDir, { recursive: true });
    assertEquals(
      files(await collectFreeformFiles(folder.outDir, assignment)),
      [],
    );
  } finally {
    await folder.done();
  }
});

test("more files than a step may publish are refused with a fault naming the limit", async () => {
  const folder = await outFolder({
    "a.md": "a",
    "b.md": "b",
    "c.md": "c",
  });
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment, {
        ...DESIGN_FILE_LIMITS,
        maxFiles: 2,
      }),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_TOO_MANY_FILES");
    assert(refused.detail.includes("at most 2"), refused.detail);
    assertEquals(refused.retryable, false);
  } finally {
    await folder.done();
  }
});

test("41 files are refused under the real limit, never cut to 40", async () => {
  const many = Object.fromEntries(
    Array.from({ length: 41 }, (_, index) => [`page-${index}.md`, "x"]),
  );
  const folder = await outFolder(many);
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_TOO_MANY_FILES");
    assert(refused.detail.includes("at most 40"), refused.detail);
  } finally {
    await folder.done();
  }
});

test("a file over the size limit is refused with a fault naming the limit", async () => {
  const folder = await outFolder({ "big.png": new Uint8Array(2 * MIB + 1) });
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment, {
        ...DESIGN_FILE_LIMITS,
        maxFileBytes: 2 * MIB,
      }),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_FILE_TOO_LARGE");
    assert(refused.detail.includes("out/big.png"), refused.detail);
    assert(refused.detail.includes("at most 2 MiB"), refused.detail);
  } finally {
    await folder.done();
  }
});

test("files that together pass the step limit are refused with a fault naming it", async () => {
  const folder = await outFolder({
    "a.png": new Uint8Array(MIB),
    "b.png": new Uint8Array(MIB),
    "c.png": new Uint8Array(MIB),
  });
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment, {
        ...DESIGN_FILE_LIMITS,
        maxStepBytes: 2 * MIB,
      }),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_TOO_LARGE");
    assert(refused.detail.includes("at most 2 MiB in all"), refused.detail);
  } finally {
    await folder.done();
  }
});

test("a link in out/ is refused, never followed", async () => {
  const folder = await outFolder({ "spec.md": "# Spec\n" });
  try {
    await writeFile(join(folder.root, "secret.md"), "outside");
    await symlink(
      join(folder.root, "secret.md"),
      join(folder.outDir, "linked.md"),
    );
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_PATH_REFUSED");
    assert(refused.detail.includes("out/linked.md"), refused.detail);
  } finally {
    await folder.done();
  }
});

test("a file type a design step does not publish is refused, and nothing is published", async () => {
  const folder = await outFolder({
    "spec.md": "# Spec\n",
    "styles.css": "body{}",
  });
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_TYPE_REFUSED");
    assert(refused.detail.includes("out/styles.css"), refused.detail);
  } finally {
    await folder.done();
  }
});

test("a file whose name Bakery cannot keep is refused", async () => {
  const folder = await outFolder({ " spaced.md": "x" });
  try {
    const refused = fault(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    assertEquals(refused.code, "FREEFORM_OUTPUT_PATH_REFUSED");
  } finally {
    await folder.done();
  }
});

test("secrets are redacted from mocks and specs, never from images", () => {
  const secret = "s3cret-token-value";
  const image = new Uint8Array(new TextEncoder().encode(`png ${secret}`));
  const redacted = redactFreeformFiles([
    {
      relativePath: "spec.md",
      bytes: new TextEncoder().encode(`token ${secret}`),
      rule: {
        kind: "spec",
        artifactType: "design",
        mediaType: "text/markdown",
      },
    },
    {
      relativePath: "shot.png",
      bytes: image,
      rule: { kind: "image", artifactType: "image", mediaType: "image/png" },
    },
  ], [secret, "short"]);
  assertEquals(
    new TextDecoder().decode(redacted[0]!.bytes),
    "token [redacted]",
  );
  assertEquals(redacted[1]!.bytes, image);
});

test("text redaction replaces every secret long enough to redact and keeps short ones", () => {
  assertEquals(
    redactFreeformText("a s3cret-token-value b s3cret-token-value c short", [
      "s3cret-token-value",
      "short",
    ]),
    "a [redacted] b [redacted] c short",
  );
  assertEquals(redactFreeformText("nothing here", []), "nothing here");
});

test("a secret in a mock never reaches the render input, so the picture cannot carry it", async () => {
  const secret = "s3cret-token-value";
  const folder = await outFolder({
    "settings.html": `<!doctype html><h1>Token ${secret}</h1>`,
  });
  try {
    const renders: MockRender[] = [];
    const runner: BrowserRunner = {
      available: () => Promise.resolve(true),
      render: (request) => {
        renders.push(request);
        return Promise.resolve(
          new TextEncoder().encode(`picture of ${request.html}`),
        );
      },
    };
    const answer = await renderMockTool(folder.outDir, runner, [secret]).call({
      path: "settings.html",
    }) as { isError: boolean };
    assertEquals(answer.isError, false);
    assertEquals(renders.length, 1);
    assert(!renders[0]!.html.includes(secret), renders[0]!.html);
    assertEquals(
      renders[0]!.html,
      "<!doctype html><h1>Token [redacted]</h1>",
    );
    const published = redactFreeformFiles(
      files(await collectFreeformFiles(folder.outDir, assignment)),
      [secret],
    );
    assertEquals(published.map((file) => file.relativePath), [
      "settings-1440x900-light.png",
      "settings.html",
    ]);
    for (const file of published) {
      assert(
        !new TextDecoder().decode(file.bytes).includes(secret),
        file.relativePath,
      );
    }
  } finally {
    await folder.done();
  }
});

test("a file that fails to publish is a retryable fault", async () => {
  const folder = await outFolder({ "spec.md": "# Spec\n" });
  try {
    const collected = files(
      await collectFreeformFiles(folder.outDir, assignment),
    );
    const outcome = await outcomeOf(collected, async (request) => {
      if (request.artifactType === "design") throw new Error("server down");
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    });
    assertEquals(outcome.status, "failed");
    if (outcome.status !== "failed") throw new Error("unreachable");
    const refused = outcome.fault as { code: string; retryable: boolean };
    assertEquals(refused.code, "FREEFORM_OUTPUT_PUBLISH_FAILED");
    assertEquals(refused.retryable, true);
  } finally {
    await folder.done();
  }
});

const naming = { prefix: "TEST_HARNESS", title: "Test" };

function request(allowedTools: readonly string[]): FreeformRequest {
  return {
    prompt: "Design the page.",
    maxTurns: 3,
    timeoutMs: 60_000,
    maxCostUsd: 1,
    allowedTools,
  };
}

test("a harness that cannot write files refuses a step that asks to, with a typed fault", () => {
  for (
    const vocabulary of [
      CODEX_FREEFORM_TOOLS,
      Object.keys(PI_FREEFORM_TOOL_NAMES),
    ]
  ) {
    const refused = freeformTools(
      request(["Read", "Write", "RenderMock"]),
      vocabulary,
      naming,
    );
    assert(!Array.isArray(refused), "the step is refused");
    const outcome = refused as ExecutionOutcome;
    if (outcome.status !== "failed") throw new Error("unreachable");
    assertEquals(
      (outcome.fault as { code: string }).code,
      "TEST_HARNESS_FREEFORM_TOOL_REFUSED",
    );
  }
});
