import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  assertNoIdentity,
  bindingAction,
  linkedMachine,
  readAs,
  readPage,
  signIn,
  withMember,
} from "../helpers/provider-sign-ins.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const IDENTITIES = [
  "adminonly-admin@example.test",
  "adminonly-dev@example.test",
];

async function enabledOf(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{ enabled: boolean }>(
    "select enabled from bakery.worker_provider_bindings where id = $1",
    [bindingId],
  )).rows[0]?.enabled;
}

async function refused(response: Response, reason?: string) {
  assertEquals(response.status, 403, await response.clone().text());
  const problem = await response.json() as { code: string; reason?: string };
  assertEquals(problem.code, "AUTH_FORBIDDEN");
  if (reason !== undefined) assertEquals(problem.reason, reason);
}

test("only an Admin lists every sign-in or turns one off or on; a Developer cannot sign out another person's", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Fay Adminonly", "developer", async (developer) => {
      const machine = await linkedMachine(fixture, "adminonly box");
      const admins = await signIn(fixture, machine, IDENTITIES[0]!);
      const mine = await signIn(fixture, machine, IDENTITIES[1]!, developer);

      await refused(await readAs(fixture, "/v1/provider-bindings", developer));
      for (const placement of [admins, mine]) {
        await refused(
          await bindingAction(fixture, placement, "turn-offs", developer),
        );
        assertEquals(await enabledOf(fixture, placement.bindingId), true);
      }
      const off = await bindingAction(fixture, admins, "turn-offs");
      assertEquals(off.status, 200, await off.clone().text());
      await off.body?.cancel();
      await refused(
        await bindingAction(fixture, admins, "turn-ons", developer),
      );
      assertEquals(await enabledOf(fixture, admins.bindingId), false);

      await refused(
        await bindingAction(fixture, admins, "sign-outs", developer),
        "account_not_yours",
      );
    })
  ));

test("a Developer reads only their own sign-ins on a machine, an Admin reads everyone's without sign-in names, and a Viewer cannot read them", () =>
  withWorkerFixture((fixture) =>
    withMember(
      fixture,
      "Gus Viewer",
      "viewer",
      (viewer) =>
        withMember(fixture, "Hal Reader", "developer", async (developer) => {
          const machine = await linkedMachine(fixture, "reader box");
          const admins = await signIn(fixture, machine, IDENTITIES[0]!);
          const mine = await signIn(
            fixture,
            machine,
            IDENTITIES[1]!,
            developer,
          );
          const path = `/v1/workers/${machine.hostId}/sign-ins`;
          const page = await readPage(fixture, path, developer);
          assertNoIdentity(page, IDENTITIES);
          assertEquals(page.items.map((item) => item.id), [mine.bindingId]);
          const own = page.items[0];
          assertEquals(own?.modelProviderAccountId, mine.accountId);
          assertEquals(own?.mine, true);

          const everyone = await readPage(fixture, path);
          assertNoIdentity(everyone, IDENTITIES);
          assertEquals(
            everyone.items.map((item) => item.id).sort(),
            [admins.bindingId, mine.bindingId].sort(),
          );
          const other = everyone.items.find((item) =>
            item.id === mine.bindingId
          );
          assertEquals(other?.modelProviderAccountId, null);
          assertEquals(other?.mine, false);

          const hidden = await readAs(fixture, path, viewer);
          assertEquals(hidden.status, 404);
          assertNoIdentity(await hidden.json(), IDENTITIES);
        }),
    )
  ));
