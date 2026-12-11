import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import {
  assertNoIdentity,
  bindingAction,
  displayName,
  linkedMachine,
  readAs,
  readPage,
  signIn,
  withMember,
} from "../helpers/provider-sign-ins.ts";
import { adminRequest } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

const IDENTITIES = [
  "list-admin-signin@example.test",
  "list-admin-signin-2@example.test",
  "list-dev-signin@example.test",
  "list-dev-signin-2@example.test",
];

test("an Admin pages every sign-in by person then machine, searches and filters, and never sees a sign-in name", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Bea Listdev", "developer", async (developer) => {
      const zeta = await linkedMachine(fixture, "Zeta Box");
      const alpha = await linkedMachine(fixture, "alpha box");
      const adminZeta = await signIn(fixture, zeta, IDENTITIES[0]!);
      const adminAlpha = await signIn(fixture, alpha, IDENTITIES[1]!);
      const devZeta = await signIn(fixture, zeta, IDENTITIES[2]!, developer);
      const devAlpha = await signIn(fixture, alpha, IDENTITIES[3]!, developer);
      const adminName = await displayName(fixture, fixture.principalId);

      const people = [
        {
          name: adminName,
          alpha: adminAlpha.bindingId,
          zeta: adminZeta.bindingId,
        },
        {
          name: "Bea Listdev",
          alpha: devAlpha.bindingId,
          zeta: devZeta.bindingId,
        },
      ].sort((a, b) =>
        a.name.toLowerCase().localeCompare(b.name.toLowerCase())
      );
      const expected = people.flatMap((person) => [person.alpha, person.zeta]);

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = cursor === null
          ? "?limit=1"
          : `?limit=1&cursor=${encodeURIComponent(cursor)}`;
        const page = await readPage(fixture, `/v1/provider-bindings${query}`);
        assertNoIdentity(page, IDENTITIES);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 10);
      assertEquals(seen, expected);
      assertEquals(pages, 4);

      const whole = await readPage(fixture, "/v1/provider-bindings");
      const devRow = whole.items.find((item) => item.id === devZeta.bindingId);
      assertEquals(devRow?.personId, developer.principalId);
      assertEquals(devRow?.personName, "Bea Listdev");
      assertEquals(devRow?.machineName, "Zeta Box");
      assertEquals(devRow?.workerHostId, zeta.hostId);
      assertEquals(devRow?.agentKey, "claude_code");
      assertEquals(devRow?.provider, "anthropic");
      assertEquals(devRow?.status, "signed_in");
      assertEquals(devRow?.mine, false);
      assertEquals(devRow?.modelProviderAccountId, null);
      assertEquals(devRow?.changeKind, null);
      const ownRow = whole.items.find((item) =>
        item.id === adminAlpha.bindingId
      );
      assertEquals(ownRow?.mine, true);
      assertEquals(ownRow?.modelProviderAccountId, adminAlpha.accountId);

      const onAlpha = await readPage(fixture, "/v1/provider-bindings?q=ALPHA");
      assertEquals(
        onAlpha.items.map((item) => item.id).sort(),
        [adminAlpha.bindingId, devAlpha.bindingId].sort(),
      );
      const bea = await readPage(fixture, "/v1/provider-bindings?q=listdev");
      assertEquals(
        bea.items.map((item) => item.id),
        [devAlpha.bindingId, devZeta.bindingId],
      );
      const wildcard = await readPage(fixture, "/v1/provider-bindings?q=%25");
      assertEquals(wildcard.items, []);

      const off = await bindingAction(fixture, devZeta, "turn-offs");
      assertEquals(off.status, 200, await off.clone().text());
      await off.body?.cancel();
      const offPage = await readPage(
        fixture,
        "/v1/provider-bindings?status=off",
      );
      assertEquals(offPage.items.map((item) => item.id), [devZeta.bindingId]);
      const signedIn = await readPage(
        fixture,
        "/v1/provider-bindings?status=signed_in",
      );
      assertEquals(signedIn.items.length, 3);
      assert(signedIn.items.every((item) => item.status === "signed_in"));

      const first = await readPage(
        fixture,
        "/v1/provider-bindings?q=box&limit=1",
      );
      assert(first.nextCursor !== null);
      const replayed = await readAs(
        fixture,
        `/v1/provider-bindings?q=alpha&limit=1&cursor=${
          encodeURIComponent(first.nextCursor)
        }`,
      );
      assertNotEquals(replayed.status, 200);
      await replayed.body?.cancel();
      const unknown = await readAs(
        fixture,
        "/v1/provider-bindings?status=lost",
      );
      assertEquals(unknown.status, 400);
      await unknown.body?.cancel();
    })
  ));

test("a machine's sign-in read lists every person's sign-in there for an Admin and only the caller's own for a Developer", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Cal Machinedev", "developer", async (developer) => {
      const here = await linkedMachine(fixture, "here box");
      const elsewhere = await linkedMachine(fixture, "elsewhere box");
      const admins = await signIn(fixture, here, IDENTITIES[0]!);
      const mine = await signIn(fixture, here, IDENTITIES[2]!, developer);
      await signIn(fixture, elsewhere, IDENTITIES[3]!, developer);

      const path = `/v1/workers/${here.hostId}/sign-ins`;
      const everyone = await readPage(fixture, path);
      assertNoIdentity(everyone, IDENTITIES);
      assertEquals(
        everyone.items.map((item) => item.id).sort(),
        [admins.bindingId, mine.bindingId].sort(),
      );
      const other = everyone.items.find((item) => item.id === mine.bindingId);
      assertEquals(other?.mine, false);
      assertEquals(other?.modelProviderAccountId, null);
      assertEquals(other?.machineName, "here box");

      const page = await readPage(fixture, path, developer);
      assertNoIdentity(page, IDENTITIES);
      assertEquals(page.items.map((item) => item.id), [mine.bindingId]);
      assertEquals(page.items[0]?.mine, true);
      assertEquals(page.items[0]?.modelProviderAccountId, mine.accountId);

      const missing = await readAs(
        fixture,
        `/v1/workers/${crypto.randomUUID()}/sign-ins`,
        developer,
      );
      assertEquals(missing.status, 404);
      await missing.body?.cancel();
    })
  ));

test("a revoked or archived machine's sign-ins leave the admin list", () =>
  withWorkerFixture(async (fixture) => {
    const live = await linkedMachine(fixture, "live box");
    const revoked = await linkedMachine(fixture, "revoked box");
    const archived = await linkedMachine(fixture, "archived box");
    const kept = await signIn(fixture, live, IDENTITIES[0]!);
    const gone = await signIn(fixture, revoked, IDENTITIES[1]!);
    const shelved = await signIn(fixture, archived, IDENTITIES[2]!);

    const before = await readPage(fixture, "/v1/provider-bindings");
    assertEquals(
      before.items.map((item) => item.id).sort(),
      [kept.bindingId, gone.bindingId, shelved.bindingId].sort(),
    );

    for (const hostId of [revoked.hostId, archived.hostId]) {
      const revocation = await adminRequest(
        fixture,
        `/v1/workers/${hostId}/revocations`,
        {},
        { method: "POST", idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(revocation.status, 200, await revocation.clone().text());
      await revocation.body?.cancel();
    }
    const archive = await adminRequest(
      fixture,
      `/v1/workers/${archived.hostId}/archives`,
      {},
      { method: "POST", idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(archive.status, 200, await archive.clone().text());
    await archive.body?.cancel();

    const after = await readPage(fixture, "/v1/provider-bindings");
    assertEquals(after.items.map((item) => item.id), [kept.bindingId]);
  }));
