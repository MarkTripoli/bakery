import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { permittedAccountPlacement } from "../../packages/persistence/src/model-key-coverage.ts";
import {
  bindingAction,
  completeSignIn,
  displayName,
  linkedMachine,
  readPage,
  signIn,
  withMember,
} from "../helpers/provider-sign-ins.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

async function history(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{
    enabled: boolean;
    disabledBy: string | null;
    disabledAt: Date | null;
    signedOutBy: string | null;
    signedOutAt: Date | null;
  }>(
    `select enabled, disabled_by_principal_id as "disabledBy",
            disabled_at as "disabledAt",
            signed_out_by_principal_id as "signedOutBy",
            signed_out_at as "signedOutAt"
       from bakery.worker_provider_bindings where id = $1`,
    [bindingId],
  )).rows[0];
}

async function audits(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  bindingId: string,
) {
  return (await fixture.pgDatabase.query<{
    operation: string;
    principalId: string;
  }>(
    `select operation, principal_id as "principalId" from bakery.audit_events
      where resource_id = $1
        and operation in ('workerProviderBindings.disable',
                          'workerProviderBindings.enable')
      order by created_at`,
    [bindingId],
  )).rows;
}

async function rowOf(
  fixture: Parameters<Parameters<typeof withWorkerFixture>[0]>[0],
  hostId: string,
  bindingId: string,
) {
  const page = await readPage(fixture, `/v1/workers/${hostId}/sign-ins`);
  return page.items.find((item) => item.id === bindingId);
}

test("turning a sign-in off and on records who and when, and work cannot be placed on it while off", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Dee Turnoff", "developer", async (developer) => {
      const machine = await linkedMachine(fixture, "turnoff box");
      const placement = await signIn(
        fixture,
        machine,
        "turnoff-signin@example.test",
        developer,
      );
      const job = {
        harness: "claude_code",
        provider: "anthropic",
        billingRoute: "subscription",
        applicationId: null,
        requestedBy: developer.principalId,
        requesterActive: true,
      };
      const place = () =>
        permittedAccountPlacement(
          fixture.pgDatabase,
          fixture.organizationId,
          machine.hostId,
          job,
        );
      assertEquals(await place(), {
        ok: true,
        placementId: placement.bindingId,
      });

      const off = await bindingAction(fixture, placement, "turn-offs");
      assertEquals(off.status, 200, await off.clone().text());
      assertEquals((await off.json()).enabled, false);
      const offState = await history(fixture, placement.bindingId);
      assertEquals(offState?.enabled, false);
      assertEquals(offState?.disabledBy, fixture.principalId);
      assert(offState?.disabledAt instanceof Date);
      assertEquals(await place(), {
        ok: false,
        reason: "no_permitted_account",
      });
      const offRow = await rowOf(fixture, machine.hostId, placement.bindingId);
      assertEquals(offRow?.status, "off");
      assertEquals(offRow?.changeKind, "turned_off");
      assertEquals(offRow?.changedById, fixture.principalId);
      assertEquals(
        offRow?.changedByName,
        await displayName(fixture, fixture.principalId),
      );
      assertEquals(offRow?.changedAt, offState?.disabledAt?.toISOString());

      const again = await bindingAction(fixture, placement, "turn-offs");
      assertEquals(again.status, 200, await again.clone().text());
      await again.body?.cancel();

      const on = await bindingAction(fixture, placement, "turn-ons");
      assertEquals(on.status, 200, await on.clone().text());
      assertEquals((await on.json()).enabled, true);
      const onState = await history(fixture, placement.bindingId);
      assertEquals(onState?.disabledBy, null);
      assertEquals(onState?.disabledAt, null);
      const onRow = await rowOf(fixture, machine.hostId, placement.bindingId);
      assertEquals(onRow?.status, "signed_in");
      assertEquals(onRow?.changeKind, null);
      assertEquals(await place(), {
        ok: true,
        placementId: placement.bindingId,
      });
      assertEquals(await audits(fixture, placement.bindingId), [
        {
          operation: "workerProviderBindings.disable",
          principalId: fixture.principalId,
        },
        {
          operation: "workerProviderBindings.enable",
          principalId: fixture.principalId,
        },
      ]);
    })
  ));

test("a sign-out records who signed it out and when, for an Admin and for the owner", () =>
  withWorkerFixture((fixture) =>
    withMember(fixture, "Eve Signout", "developer", async (developer) => {
      const machine = await linkedMachine(fixture, "signout box");
      const byAdmin = await signIn(
        fixture,
        machine,
        "signout-a@example.test",
        developer,
      );
      const byOwner = await signIn(
        fixture,
        machine,
        "signout-b@example.test",
        developer,
      );

      const admin = await bindingAction(fixture, byAdmin, "sign-outs");
      assertEquals(admin.status, 200, await admin.clone().text());
      await admin.body?.cancel();
      const adminState = await history(fixture, byAdmin.bindingId);
      assertEquals(adminState?.signedOutBy, fixture.principalId);
      assert(adminState?.signedOutAt instanceof Date);
      const adminRow = await rowOf(fixture, machine.hostId, byAdmin.bindingId);
      assertEquals(adminRow?.status, "signed_out");
      assertEquals(adminRow?.changeKind, "signed_out");
      assertEquals(adminRow?.changedById, fixture.principalId);
      assertEquals(adminRow?.changedAt, adminState?.signedOutAt?.toISOString());

      const own = await bindingAction(fixture, byOwner, "sign-outs", developer);
      assertEquals(own.status, 200, await own.clone().text());
      await own.body?.cancel();
      const ownRow = await rowOf(fixture, machine.hostId, byOwner.bindingId);
      assertEquals(ownRow?.changeKind, "signed_out");
      assertEquals(ownRow?.changedById, developer.principalId);
      assertEquals(ownRow?.changedByName, "Eve Signout");
    })
  ));

test("an old sign-out is not shown once the sign-in is back and a later check fails", () =>
  withWorkerFixture(async (fixture) => {
    const machine = await linkedMachine(fixture, "resign box");
    const placement = await signIn(fixture, machine, "resign@example.test");

    const out = await bindingAction(fixture, placement, "sign-outs");
    assertEquals(out.status, 200, await out.clone().text());
    await out.body?.cancel();
    const signedOut = await rowOf(fixture, machine.hostId, placement.bindingId);
    assertEquals(signedOut?.changeKind, "signed_out");

    await completeSignIn(
      fixture,
      machine,
      placement.bindingId,
      "resign@example.test",
    );
    const back = await rowOf(fixture, machine.hostId, placement.bindingId);
    assertEquals(back?.status, "signed_in");
    assertEquals(back?.changeKind, null);
    const cleared = await history(fixture, placement.bindingId);
    assertEquals(cleared?.signedOutBy, null);
    assertEquals(cleared?.signedOutAt, null);

    const again = await bindingAction(fixture, placement, "sign-outs");
    assertEquals(again.status, 200, await again.clone().text());
    await again.body?.cancel();
    await fixture.pgDatabase.query(
      `update bakery.worker_provider_bindings
          set safe_problem = 'PROVIDER_CHECK_FAILED'
        where id = $1`,
      [placement.bindingId],
    );
    const failed = await rowOf(fixture, machine.hostId, placement.bindingId);
    assertEquals(failed?.status, "signed_out");
    assertEquals(failed?.changeKind, null);
    assertEquals(failed?.changedById, null);
  }));
