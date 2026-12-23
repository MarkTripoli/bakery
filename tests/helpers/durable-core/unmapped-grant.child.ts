import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import {
  type DurableCoreCommandRunner,
  errorText,
  runDurableCoreProof,
} from "../../../scripts/prove-durable-core.ts";
import { createGrantCheckout, grantProofRunner } from "./grant-fixture.ts";

const [workDirectory, devContainerUid] = process.argv.slice(2);
const root = join(workDirectory!, "checkout");
const refusals: string[] = [];

const runForReal: DurableCoreCommandRunner = (command, args, options) => {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.stdin,
    encoding: "utf8",
  });
  if (command === "setfacl" && result.status !== 0) {
    refusals.push(result.stderr);
  }
  return Promise.resolve({
    success: result.status === 0,
    code: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  });
};

const checkoutAcl = () =>
  spawnSync("getfacl", ["-p", "-R", root], { encoding: "utf8" }).stdout;

await createGrantCheckout(root);
const aclBefore = checkoutAcl();
let error = "";
try {
  await runDurableCoreProof({
    root,
    proofDirectory: join(workDirectory!, "proof"),
    runner: grantProofRunner(Number(devContainerUid), runForReal),
  });
} catch (failure) {
  error = errorText(failure);
}
process.stdout.write(
  JSON.stringify({ error, refusals, aclBefore, aclAfter: checkoutAcl() }),
);
