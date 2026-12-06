import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createCheckExecutor } from "../../../apps/worker/src/check-runner.ts";
import { createDeterministicExecutor } from "../../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../../apps/worker/src/types.ts";

type ChildInput = {
  readonly repository: string;
  readonly stateDir: string;
  readonly credentialPaths: readonly string[];
  readonly hiddenSentinel: string;
  readonly assignment: JobAssignment;
};

const input = JSON.parse(process.argv[2]!) as ChildInput;

const restricted = !existsSync(input.hiddenSentinel);

const executor = createCheckExecutor(createDeterministicExecutor(), {
  repository: input.repository,
  stateDir: input.stateDir,
  commandTimeLimitMs: 20_000,
  credentialPaths: input.credentialPaths,
  publishFor: () => (request) =>
    Promise.resolve({
      artifactId: randomUUID(),
      versionId: randomUUID(),
      sha256: createHash("sha256").update(request.bytes).digest("hex"),
    }),
});
const outcome = await executor.execute(
  input.assignment,
  new AbortController().signal,
);
const leftover = await readdir(join(input.stateDir, "checks")).catch(
  (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  },
);
console.log(JSON.stringify({ restricted, outcome, leftover }));
