import { largeInputTools } from "../../apps/worker/src/large-inputs.ts";
import type { ToolGatewayFactory } from "../../apps/worker/src/tool-gateway.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

export const LARGE_INPUT_TEXT = "a large dataset";
export const LARGE_INPUT_TOKEN = "gateway-token-for-the-session";
export const LARGE_INPUT_URL = "http://127.0.0.1:1/mcp";

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as unknown as BufferSource,
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function largeInputFixture() {
  const bytes = new TextEncoder().encode(LARGE_INPUT_TEXT);
  const digest = await sha256Hex(bytes);
  const versionId = crypto.randomUUID();
  const ranges: { offset: number; length: number }[] = [];
  const readRange = (range: { offset: number; length: number }) => {
    ranges.push({ offset: range.offset, length: range.length });
    return Promise.resolve({
      attemptId: versionId,
      runId: versionId,
      versionId,
      digest,
      sizeBytes: bytes.length,
      ...range,
      contentBase64: btoa(
        LARGE_INPUT_TEXT.slice(range.offset, range.offset + range.length),
      ),
    });
  };
  const pin = {
    entryKind: "file" as const,
    slot: "dataset",
    path: "dataset.txt",
    digest,
    sizeBytes: bytes.length,
    mediaType: "text/plain",
    lazy: true,
    versionId,
  };
  const toolGateway: ToolGatewayFactory = (assignment) =>
    Promise.resolve({
      url: LARGE_INPUT_URL,
      token: LARGE_INPUT_TOKEN,
      tools: [],
      builtinTools: largeInputTools(assignment.contextInputs ?? [], readRange),
      mcpConfig: () => ({}),
      close: () => Promise.resolve(),
    });
  return {
    versionId,
    digest,
    ranges,
    readRange,
    toolGateway,
    withContext: (assignment: JobAssignment) =>
      ({ ...assignment, contextInputs: [pin] }) as JobAssignment,
    readAttemptContext: () =>
      Promise.resolve({
        inputs: [{
          artifactVersionId: versionId,
          artifactId: crypto.randomUUID(),
          digest,
          sizeBytes: bytes.length,
          mediaType: "text/plain",
          lazy: true as const,
        }],
        facts: null,
        readRange,
      }),
  };
}
