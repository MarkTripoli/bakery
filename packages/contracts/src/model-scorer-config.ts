import { z } from "zod";

export const MODEL_SCORER_HARNESSES = Object.freeze(
  ["claude_code", "codex", "pi"] as const,
);

export const MODEL_SCORER_RUBRIC_MAX_LENGTH = 16_000;

export const ModelScorerConfig = z.object({
  harness: z.enum(MODEL_SCORER_HARNESSES).describe(
    "Machine harness that runs the scorer with the machine's own sign-in; the server never calls a model or holds a provider key.",
  ),
  agentVersionId: z.uuid().describe(
    "Agent version the scorer runs as; its harness must equal the one pinned here, and so must its billed model when it has a billing policy. An organization that enforces spend limits requires the billing policy.",
  ),
  model: z.string().trim().min(1).max(200).describe(
    "Exact model the harness must use, pinned so two runs of the same batch score the same way.",
  ),
  rubric: z.string().trim().min(1).max(MODEL_SCORER_RUBRIC_MAX_LENGTH)
    .describe(
      "Prompt the model scores each output against; pinned with the scorer revision.",
    ),
  passThreshold: z.number().min(0).max(1).describe(
    "Lowest score from 0 to 1 that counts as a pass.",
  ),
}).strict().describe(
  "Config of a model scorer: the harness, model and rubric pinned for one scorer revision, and the score that passes.",
);

export type ModelScorerConfig = z.infer<typeof ModelScorerConfig>;
