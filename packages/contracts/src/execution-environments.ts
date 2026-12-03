import { z } from "zod";

export const EXECUTION_ENVIRONMENT_CAPABILITIES = [
  "create_from_snapshot",
  "expose_port",
  "pause_resume",
  "snapshot",
] as const;

export type ExecutionEnvironmentCapability =
  typeof EXECUTION_ENVIRONMENT_CAPABILITIES[number];

export const ExecutionEnvironmentCapabilitySchema = z.enum(
  EXECUTION_ENVIRONMENT_CAPABILITIES,
).describe(
  "An optional port operation an adapter may lack; a call to a missing one fails with unsupported_capability instead of doing nothing.",
);

export const EXECUTION_ENVIRONMENT_ERROR_CODES = [
  "unsupported_capability",
  "environment_not_found",
  "environment_destroyed",
  "environment_paused",
  "environment_not_paused",
  "snapshot_not_found",
  "invalid_request",
  "provider_unavailable",
  "credentials_rejected",
] as const;

export type ExecutionEnvironmentErrorCode =
  typeof EXECUTION_ENVIRONMENT_ERROR_CODES[number];

export const ExecutionEnvironmentErrorCodeSchema = z.enum(
  EXECUTION_ENVIRONMENT_ERROR_CODES,
).describe(
  "Named failure of an execution-environment call, so callers branch on the cause rather than on message text.",
);

export function isExecutionEnvironmentErrorCode(
  value: unknown,
): value is ExecutionEnvironmentErrorCode {
  return ExecutionEnvironmentErrorCodeSchema.safeParse(value).success;
}

export const ExecutionProviderSlugSchema = z.string().regex(
  /^[a-z][a-z0-9-]*$/,
).describe(
  "Lowercase registry slug of the execution provider adapter that owns the environment, such as local-fake.",
);

export const ExecutionEnvironmentIdSchema = z.string().min(1).max(200)
  .describe(
    "Provider-issued opaque environment identifier; meaningful only to the adapter that created it.",
  );

export const ExecutionSnapshotIdSchema = z.string().min(1).max(200).describe(
  "Provider-issued opaque snapshot identifier that a later create can start from.",
);

export const ExecutionEnvironmentLimitsSchema = z.object({
  timeLimitSeconds: z.number().int().positive().max(7 * 24 * 60 * 60)
    .describe(
      "Wall-clock lifetime in whole seconds from creation; past it the environment is due for destruction.",
    ),
  spendCapUsdCents: z.number().int().positive().describe(
    "Most the environment may cost, in whole US cents, before it is due for destruction.",
  ),
}).strict().describe(
  "Time limit and spend cap every environment carries so a crashed run never leaves a bill running.",
);

export const ExecutionEnvironmentOwnershipSchema = z.object({
  organizationId: z.string().uuid().describe(
    "Organization that owns the environment and pays for it.",
  ),
  ownerId: z.string().min(1).max(200).describe(
    "Principal that asked for the environment, used for audit and cleanup.",
  ),
  taskId: z.string().min(1).max(200).describe(
    "Task the environment serves; one task may hold several environments over its life.",
  ),
}).strict().describe(
  "Who owns an environment and which task it serves.",
);

export const ExecutionEnvironmentSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image").describe(
      "Start from a provider image or template.",
    ),
    image: z.string().min(1).max(500).describe(
      "Provider image or template reference, such as an OCI image name.",
    ),
  }).strict().describe("Start a fresh environment from an image."),
  z.object({
    kind: z.literal("snapshot").describe(
      "Start from an earlier snapshot of the same provider.",
    ),
    snapshotId: ExecutionSnapshotIdSchema,
  }).strict().describe(
    "Start an environment from a snapshot; needs the create_from_snapshot capability.",
  ),
]).describe("What a new environment starts from.");

export const CreateExecutionEnvironmentRequestSchema = z.object({
  ownership: ExecutionEnvironmentOwnershipSchema,
  source: ExecutionEnvironmentSourceSchema,
  limits: ExecutionEnvironmentLimitsSchema,
}).strict().describe(
  "Request to start one execution environment for a task.",
);

export const ExecutionEnvironmentStateSchema = z.enum([
  "running",
  "paused",
  "destroyed",
]).describe(
  "Lifecycle state: running accepts commands, paused keeps files but runs nothing, destroyed is final.",
);

export const ExecutionEnvironmentDescriptorSchema = z.object({
  environmentId: ExecutionEnvironmentIdSchema,
  providerSlug: ExecutionProviderSlugSchema,
  state: ExecutionEnvironmentStateSchema,
  ownership: ExecutionEnvironmentOwnershipSchema,
  limits: ExecutionEnvironmentLimitsSchema,
  createdAt: z.string().datetime({ offset: true }).describe(
    "When the provider created the environment.",
  ),
  expiresAt: z.string().datetime({ offset: true }).describe(
    "createdAt plus the time limit; the environment is due for destruction after it.",
  ),
}).strict().describe(
  "One execution environment as the port reports it.",
);

export const ExecutionCommandSchema = z.object({
  argv: z.array(
    z.string().max(100_000).describe(
      "One argument, passed as is with no shell.",
    ),
  )
    .min(1).max(1000).describe(
      "Program and arguments; the first entry is the program.",
    ),
  cwd: z.string().max(4096).optional().describe(
    "Working directory relative to the environment workspace; omitted means the workspace root.",
  ),
  env: z.record(
    z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).describe(
      "Environment variable name.",
    ),
    z.string().max(100_000).describe("Environment variable value."),
  ).optional().describe(
    "Extra environment variables for this command only; omitted adds none.",
  ),
}).strict().describe("A command to run inside an environment.");

export const ExecutionOutputStreamSchema = z.enum(["stdout", "stderr"])
  .describe("Which output stream a chunk came from.");

export const ExecutionCommandEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("output").describe("A chunk of command output."),
    sequence: z.number().int().nonnegative().describe(
      "Position of the event in this command's stream, starting at zero and strictly increasing.",
    ),
    stream: ExecutionOutputStreamSchema,
    data: z.string().describe("UTF-8 text of the chunk as it arrived."),
  }).strict().describe("Output the command wrote, in arrival order."),
  z.object({
    kind: z.literal("exit").describe("The command finished."),
    sequence: z.number().int().nonnegative().describe(
      "Position of the event; always the last one in the stream.",
    ),
    exitCode: z.number().int().describe(
      "Process exit code; 0 means success.",
    ),
  }).strict().describe("Final event of a command stream."),
]).describe("One event in a command's streamed output.");

export const ExecutionFilePathSchema = z.string().min(1).max(4096).describe(
  "File path relative to the environment workspace; paths that leave the workspace are rejected.",
);

export const ExecutionExposedPortSchema = z.object({
  port: z.number().int().min(1).max(65_535).describe(
    "Port inside the environment that is reachable.",
  ),
  url: z.string().url().describe(
    "URL a caller outside the environment uses to reach the port.",
  ),
}).strict().describe("A port the provider made reachable.");

export const ExecutionSnapshotDescriptorSchema = z.object({
  snapshotId: ExecutionSnapshotIdSchema,
  environmentId: ExecutionEnvironmentIdSchema,
  providerSlug: ExecutionProviderSlugSchema,
  createdAt: z.string().datetime({ offset: true }).describe(
    "When the snapshot was taken.",
  ),
}).strict().describe(
  "A saved copy of an environment's files that a later create can start from.",
);

export const ExecutionProviderCapabilitiesSchema = z.array(
  ExecutionEnvironmentCapabilitySchema,
).describe(
  "Optional operations an adapter supports; anything absent fails with unsupported_capability.",
);

export const ExecutionEnvironmentFailureSchema = z.object({
  code: ExecutionEnvironmentErrorCodeSchema,
  providerSlug: ExecutionProviderSlugSchema,
  providerName: z.string().min(1).describe(
    "Human name of the provider shown in the message, such as Local sandbox.",
  ),
  message: z.string().min(1).describe(
    "Plain sentence naming the provider and what went wrong.",
  ),
  fix: z.string().min(1).describe(
    "Plain sentence telling the reader what to do next.",
  ),
}).strict().describe(
  "Typed failure of an execution-environment call, safe to show to the person running the task.",
);

export const SANDBOX_PROVIDER_STATUSES = [
  "ready",
  "key_rejected",
  "not_tested",
] as const;

export const SandboxProviderStatusSchema = z.enum(SANDBOX_PROVIDER_STATUSES)
  .describe(
    "Whether a sandbox provider is usable: ready after a test worked, key_rejected when the provider refused the key, not_tested until a test or a new key.",
  );

export const SANDBOX_STOP_REASONS = [
  "time_limit",
  "spend_cap",
  "finished",
  "start_failed",
] as const;

export const SandboxStopReasonSchema = z.enum(SANDBOX_STOP_REASONS).describe(
  "Why Bakery stopped a sandbox: it reached its time limit or spend cap, its work finished, or the provider could not start it.",
);

export const SandboxEnvironmentRecordSchema = z.object({
  id: z.string().uuid().describe(
    "Bakery's id for the sandbox, stable from before the provider is asked to start it.",
  ),
  organizationId: z.string().uuid().describe(
    "Organization that owns the sandbox and pays for it.",
  ),
  ownerPrincipalId: z.string().uuid().describe(
    "Principal that started the sandbox.",
  ),
  taskId: z.string().uuid().nullable().describe(
    "Task the sandbox serves, or null for the sandbox a connection test starts.",
  ),
  runId: z.string().uuid().nullable().describe(
    "Workflow run the sandbox serves, or null when it serves the task alone.",
  ),
  sandboxProviderId: z.string().uuid().describe(
    "The organization's sandbox provider settings the sandbox started with.",
  ),
  provider: ExecutionProviderSlugSchema,
  providerEnvironmentId: ExecutionEnvironmentIdSchema.nullable().describe(
    "The provider's id for the sandbox, or null when the provider never started it.",
  ),
  startedAt: z.string().datetime({ offset: true }).describe(
    "When Bakery asked the provider to start the sandbox.",
  ),
  deadlineAt: z.string().datetime({ offset: true }).describe(
    "When the time limit runs out and Bakery destroys the sandbox.",
  ),
  spendCapUsdCents: z.number().int().positive().describe(
    "Most the sandbox may cost, in whole US cents.",
  ),
  spendUsdCents: z.number().int().nonnegative().describe(
    "What the sandbox has cost so far, in whole US cents.",
  ),
  state: ExecutionEnvironmentStateSchema,
  stopReason: SandboxStopReasonSchema.nullable().describe(
    "Why Bakery stopped or is stopping the sandbox, or null while it may run.",
  ),
  stopMessage: z.string().nullable().describe(
    "Plain sentence the task shows about why the sandbox stopped, or null.",
  ),
}).strict().describe(
  "One sandbox in the ledger: who owns it, what it may spend and run for, and why it stopped.",
);

export type SandboxProviderStatus = z.infer<typeof SandboxProviderStatusSchema>;
export type SandboxStopReason = z.infer<typeof SandboxStopReasonSchema>;
export type SandboxEnvironmentRecord = z.infer<
  typeof SandboxEnvironmentRecordSchema
>;
export type ExecutionEnvironmentLimits = z.infer<
  typeof ExecutionEnvironmentLimitsSchema
>;
export type ExecutionEnvironmentOwnership = z.infer<
  typeof ExecutionEnvironmentOwnershipSchema
>;
export type ExecutionEnvironmentSource = z.infer<
  typeof ExecutionEnvironmentSourceSchema
>;
export type CreateExecutionEnvironmentRequest = z.infer<
  typeof CreateExecutionEnvironmentRequestSchema
>;
export type ExecutionEnvironmentState = z.infer<
  typeof ExecutionEnvironmentStateSchema
>;
export type ExecutionEnvironmentDescriptor = z.infer<
  typeof ExecutionEnvironmentDescriptorSchema
>;
export type ExecutionCommand = z.infer<typeof ExecutionCommandSchema>;
export type ExecutionCommandEvent = z.infer<typeof ExecutionCommandEventSchema>;
export type ExecutionExposedPort = z.infer<typeof ExecutionExposedPortSchema>;
export type ExecutionSnapshotDescriptor = z.infer<
  typeof ExecutionSnapshotDescriptorSchema
>;
export type ExecutionEnvironmentFailure = z.infer<
  typeof ExecutionEnvironmentFailureSchema
>;
