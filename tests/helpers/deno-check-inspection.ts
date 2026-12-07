import {
  RepositoryInspectionJobInputSchema,
  RepositoryInspectionReceiptSchema,
} from "../../packages/contracts/src/repository-inspection.ts";

const id = "00000000-0000-4000-8000-000000000001";
const digest = "a".repeat(64);

export function denoCheckInspection() {
  const owner = {
    inspectionId: id,
    jobId: id,
    organizationId: id,
    applicationId: id,
    repositoryId: id,
  };
  const source = {
    mappingRevision: "deno-check-1",
    mappingDigest: digest,
    baseSha: "b".repeat(40),
    manifestDigest: digest,
    skipped: { count: 0, entries: [] },
    envelopeDigest: digest,
    envelopeBytes: 1,
    decodedBytes: 0,
    entryCount: 0,
  };
  const input = RepositoryInspectionJobInputSchema.parse({
    ...owner,
    baseline: {
      profileId: id,
      revision: 1,
      digest,
      repositoryVersion: 1,
      defaultBranch: "main",
    },
    profile: {
      id,
      revision: 2,
      digest,
      config: {
        schemaVersion: 2,
        workflow: { kind: "fixed" },
        branches: { base: "main", allowedPatterns: ["feature/*"] },
        worktree: { root: ".bakery/worktrees" },
        checkPolicy: {
          schemaVersion: 1,
          platform: "linux",
          tools: [{ tool: "deno", required: true }],
          checks: ["good", "bad"].map((check) => ({
            id: check,
            template: "deno.check.v1",
            tool: "deno",
            required: true,
            paths: [`${check}.ts`],
          })),
        },
      },
    },
    source,
  });
  const receipt = RepositoryInspectionReceiptSchema.parse({
    ...owner,
    inputDigest: digest,
    source,
    attemptId: id,
    fence: "1",
    workerHostId: id,
    workerSessionId: id,
    workerSessionGeneration: "1",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  return { input, receipt };
}
