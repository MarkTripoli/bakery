import { Buffer } from "node:buffer";
import { z } from "zod";
import {
  MAX_CONTEXT_INPUT_RANGE_BYTES,
  type WorkerInputRange,
  type WorkerInputRangeResponse,
} from "@bakery/contracts/worker-input-read";
import type {
  BuiltinGatewayTool,
  GatewayCallResult,
} from "./files-gateway-tools.ts";
import type { JobAssignment } from "./types.ts";

export const MAX_FETCHED_LARGE_INPUT_BYTES = 64 * 1024 * 1024;
export const LARGE_INPUT_TOOL_NAME = "bakery_input_read";
export const MAX_LARGE_INPUT_TOOL_BYTES = 24 * 1024;

export type ReadPinnedRange = (
  range: WorkerInputRange,
) => Promise<WorkerInputRangeResponse>;

type ContextPin = NonNullable<JobAssignment["contextInputs"]>[number];

async function readSlice(
  read: ReadPinnedRange,
  range: WorkerInputRange,
): Promise<Uint8Array> {
  const bytes = Buffer.from((await read(range)).contentBase64, "base64");
  if (bytes.byteLength !== range.length) {
    throw new Error(
      `the range read of ${range.versionId} at ${range.offset} answered ${bytes.byteLength} of ${range.length} bytes`,
    );
  }
  return bytes;
}

export async function readWholeByRange(
  read: ReadPinnedRange,
  versionId: string,
  sizeBytes: number,
): Promise<Uint8Array> {
  const whole = new Uint8Array(sizeBytes);
  for (let offset = 0; offset < sizeBytes;) {
    const length = Math.min(MAX_CONTEXT_INPUT_RANGE_BYTES, sizeBytes - offset);
    whole.set(await readSlice(read, { versionId, offset, length }), offset);
    offset += length;
  }
  return whole;
}

type PinnedFile = Readonly<
  { sizeBytes: number; lazy?: boolean; versionId?: string }
>;

function lazySizes(pins: readonly ContextPin[]): ReadonlyMap<string, number> {
  const files = pins.flatMap((pin): readonly PinnedFile[] =>
    pin.entryKind === "folder" ? pin.files ?? [] : [pin]
  );
  const sizes = new Map<string, number>();
  for (const file of files) {
    if (file.lazy === true && file.versionId !== undefined) {
      sizes.set(file.versionId, file.sizeBytes);
    }
  }
  return sizes;
}

const ToolArguments = z.object({
  versionId: z.string().uuid().describe(
    "Version id of a large input, as CONTEXT.md lists it.",
  ),
  offset: z.number().int().nonnegative().describe(
    "Zero-based byte to start reading at.",
  ),
  length: z.number().int().min(1).max(MAX_LARGE_INPUT_TOOL_BYTES).optional()
    .describe("Most bytes to read; omit for the largest slice."),
}).strict().describe("Arguments of one read of a large input.");

export function offersLargeInputRead(
  gateway:
    | Readonly<
      { builtinTools: readonly Readonly<{ name: string }>[] }
    >
    | null,
): boolean {
  return gateway?.builtinTools.some((tool) =>
    tool.name === LARGE_INPUT_TOOL_NAME
  ) ?? false;
}

function asText(bytes: Uint8Array) {
  for (let cut = 0; cut < Math.min(4, bytes.byteLength); cut++) {
    const kept = bytes.subarray(0, bytes.byteLength - cut);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(kept);
      return { readBytes: kept.byteLength, text };
    } catch {
      continue;
    }
  }
  return undefined;
}

const SHORT_ESCAPE_CONTROLS: ReadonlySet<string> = new Set([
  "\b",
  "\t",
  "\n",
  "\f",
  "\r",
]);
const LONG_ESCAPE_EXTRA = 5;

function lengthWithLongEscapes(text: string): number {
  let length = text.length;
  for (const char of text) {
    if (char < " " && !SHORT_ESCAPE_CONTROLS.has(char)) {
      length += LONG_ESCAPE_EXTRA;
    }
  }
  return length;
}

function decoded(bytes: Uint8Array) {
  const base64 = Buffer.from(bytes).toString("base64");
  const read = asText(bytes);
  if (read && lengthWithLongEscapes(read.text) <= base64.length) return read;
  return { readBytes: bytes.byteLength, base64 };
}

function answer(text: string, isError = false): GatewayCallResult {
  return { content: [{ type: "text", text }], isError };
}

export const LARGE_INPUT_TOOL_DESCRIPTION =
  "Read one slice of a large input of this step, as listed in CONTEXT.md. The answer gives the text (or base64 for bytes that are not text) and readBytes; continue from offset plus readBytes.";

export const LARGE_INPUT_TOOL_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["versionId", "offset"],
  properties: {
    versionId: { type: "string", format: "uuid" },
    offset: { type: "integer", minimum: 0 },
    length: {
      type: "integer",
      minimum: 1,
      maximum: MAX_LARGE_INPUT_TOOL_BYTES,
    },
  },
});

export function largeInputTools(
  pins: readonly ContextPin[],
  read: ReadPinnedRange,
): BuiltinGatewayTool[] {
  const sizes = lazySizes(pins);
  if (sizes.size === 0) return [];
  return [{
    name: LARGE_INPUT_TOOL_NAME,
    description: LARGE_INPUT_TOOL_DESCRIPTION,
    readOnly: true,
    inputSchema: LARGE_INPUT_TOOL_SCHEMA,
    call: async (args) => {
      const parsed = ToolArguments.safeParse(args);
      if (!parsed.success) {
        return answer(
          `Give versionId, offset, and optionally length up to ${MAX_LARGE_INPUT_TOOL_BYTES}.`,
          true,
        );
      }
      const { versionId, offset } = parsed.data;
      const sizeBytes = sizes.get(versionId);
      if (sizeBytes === undefined) {
        return answer("That version is not a large input of this step.", true);
      }
      if (offset >= sizeBytes) {
        return answer(`The input ends at byte ${sizeBytes}.`, true);
      }
      const length = Math.min(
        parsed.data.length ?? MAX_LARGE_INPUT_TOOL_BYTES,
        sizeBytes - offset,
      );
      try {
        const bytes = await readSlice(read, { versionId, offset, length });
        return answer(
          JSON.stringify({ versionId, offset, sizeBytes, ...decoded(bytes) }),
        );
      } catch (error) {
        return answer(
          `The read failed: ${
            error instanceof Error ? error.message : "unknown"
          }`,
          true,
        );
      }
    },
  }];
}
