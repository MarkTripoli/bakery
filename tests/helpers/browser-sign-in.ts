import {
  generateSignInKeyPair,
} from "../../packages/contracts/src/sign-in-code.ts";
import type { withWorkerFixture } from "./worker-execution/scenarios.ts";

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

export async function markMachineHeard(fixture: Fixture, hostId: string) {
  await fixture.pgDatabase.query(
    `update bakery.worker_hosts set last_heartbeat_at = clock_timestamp()
     where id = $1`,
    [hostId],
  );
}

export async function browserStartBody(fixture: Fixture, hostId: string) {
  await markMachineHeard(fixture, hostId);
  const { publicKey } = await generateSignInKeyPair();
  return { browserPublicKey: publicKey };
}
