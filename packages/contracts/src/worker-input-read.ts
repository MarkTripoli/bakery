import { z } from "zod";

export const LAZY_CONTEXT_INPUT_BYTES = 8 * 1024 * 1024;

export const MAX_CONTEXT_INPUT_RANGE_BYTES = 8 * 1024 * 1024;

export function readsByRange(sizeBytes: number): boolean {
  return sizeBytes > LAZY_CONTEXT_INPUT_BYTES;
}

const decimal = z.string().regex(/^(0|[1-9][0-9]{0,15})$/).describe(
  "Non-negative decimal integer as it appears in a query string.",
);

export const WorkerInputRangeQuerySchema = z.object({
  versionId: z.string().uuid().describe(
    "Artifact version or working file version the attempt's run pinned at admission; any other version is refused as not found.",
  ),
  offset: decimal.describe(
    "Zero-based byte offset of the first byte to read from the pinned input.",
  ),
  length: decimal.describe(
    "Number of bytes to read; offset plus length must not pass the pinned size, and length is at most the range ceiling.",
  ),
}).strict().describe(
  "Query of a ranged read of one input pinned to the attempt's run: which version, from which byte, and how many bytes.",
);

export const WorkerInputRangeSchema = z.object({
  versionId: z.string().uuid().describe(
    "Artifact version or working file version the attempt's run pinned at admission.",
  ),
  offset: z.number().int().nonnegative().describe(
    "Zero-based byte offset of the first byte read.",
  ),
  length: z.number().int().positive().max(MAX_CONTEXT_INPUT_RANGE_BYTES)
    .describe("Number of bytes read, between one and the range ceiling."),
}).strict().describe(
  "A ranged read of one pinned input, parsed from its query string.",
);

export type WorkerInputRange = z.infer<typeof WorkerInputRangeSchema>;

export const WorkerInputRangeResponseSchema = z.object({
  attemptId: z.string().uuid().describe("Attempt the read was served to."),
  runId: z.string().uuid().describe("Run whose admission pin was read."),
  versionId: z.string().uuid().describe(
    "Pinned artifact version or working file version the bytes came from.",
  ),
  digest: z.string().regex(/^[0-9a-f]{64}$/).describe(
    "SHA-256 of the whole pinned input, as admission pinned it; a range is a slice of exactly these bytes.",
  ),
  sizeBytes: z.number().int().nonnegative().describe(
    "Size of the whole pinned input in bytes.",
  ),
  offset: z.number().int().nonnegative().describe(
    "Zero-based byte offset of the first byte served.",
  ),
  length: z.number().int().positive().describe("Number of bytes served."),
  contentBase64: z.string().describe(
    "The served bytes of the range, base64 encoded.",
  ),
}).strict().describe(
  "One ranged read of a pinned input: which version and digest it came from, where the slice starts, and the slice's bytes.",
);

export type WorkerInputRangeResponse = z.infer<
  typeof WorkerInputRangeResponseSchema
>;

export function parseWorkerInputRange(
  query: Readonly<Record<string, string | undefined>>,
): WorkerInputRange | null {
  const parsed = WorkerInputRangeQuerySchema.safeParse(query);
  if (!parsed.success) return null;
  const range = WorkerInputRangeSchema.safeParse({
    versionId: parsed.data.versionId,
    offset: Number(parsed.data.offset),
    length: Number(parsed.data.length),
  });
  return range.success ? range.data : null;
}
