import { assertEquals } from "@std/assert";
import { seedOrganization } from "../helpers/coordinator-turns.ts";
import {
  json,
  PROPOSED,
  PUBLISHABLE,
  refusal,
  seedWorkflowDraft,
  send,
  type Who,
  withFixture,
} from "../helpers/definition-authoring.ts";

type Fixture = Parameters<Parameters<typeof withFixture>[0]>[0];

async function draftOf(fixture: Fixture, workflowId: string) {
  const row = await fixture.pgDatabase.query<
    { version: number; definition: unknown }
  >(
    `select version, definition from bakery.workflow_drafts where workflow_id = $1`,
    [workflowId],
  );
  return row.rows[0];
}

async function editedOnce(fixture: Fixture, who: Who, slug: string) {
  const { workflowId, draft } = await seedWorkflowDraft(fixture, who, slug);
  const saved = await json<{ id: string; version: number }>(
    await send(
      fixture,
      who,
      "PATCH",
      `/v1/workflows/${workflowId}/versions/${draft.id}`,
      { body: { definition: PROPOSED }, ifMatch: draft.version },
    ),
    200,
  );
  return { workflowId, draft: saved };
}

Deno.test("a locked Bakery source cannot be changed through an approved proposal", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "sec-edit-locked", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "sec-edit-locked-flow",
    );
    const proposal = await json<{ id: string; version: number }>(
      await send(
        fixture,
        person,
        "POST",
        `/v1/workflows/${workflowId}/edit-proposals`,
        { body: { baseDraftVersion: draft.version, definition: PROPOSED } },
      ),
      201,
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_definitions set origin_kind = 'catalog'
        where organization_id = $1 and id = $2`,
      [seed.organizationId, workflowId],
    );
    const approve = await send(
      fixture,
      person,
      "POST",
      `/v1/workflow-edit-proposals/${proposal.id}/decisions`,
      { body: { decision: "approve" }, ifMatch: proposal.version },
    );
    assertEquals(await refusal(approve), {
      status: 409,
      code: "STATE_CONFLICT",
    });
    const undo = await send(
      fixture,
      person,
      "POST",
      `/v1/workflows/${workflowId}/versions/${draft.id}/undo`,
      { ifMatch: draft.version },
    );
    assertEquals((await refusal(undo)).status, 409);
    const stored = await draftOf(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PUBLISHABLE);
  }));

Deno.test("another organization can neither copy a workflow nor read or undo its draft history", () =>
  withFixture(async (fixture) => {
    const owner = await seedOrganization(fixture, "sec-edit-owner", {
      role: "admin",
    });
    const stranger = await seedOrganization(fixture, "sec-edit-stranger", {
      role: "admin",
    });
    const { workflowId, draft } = await editedOnce(
      fixture,
      { seed: owner },
      "sec-edit-owner-flow",
    );
    const outsider = { seed: stranger };
    assertEquals(
      (await refusal(
        await send(
          fixture,
          outsider,
          "POST",
          `/v1/workflows/${workflowId}/copy`,
          {
            body: { slug: "stolen", name: "Stolen", description: "" },
          },
        ),
      )).status,
      404,
    );
    assertEquals(
      (await refusal(
        await send(
          fixture,
          outsider,
          "GET",
          `/v1/workflows/${workflowId}/draft-revisions`,
        ),
      )).status,
      404,
    );
    assertEquals(
      (await refusal(
        await send(
          fixture,
          outsider,
          "POST",
          `/v1/workflows/${workflowId}/versions/${draft.id}/undo`,
          { ifMatch: draft.version },
        ),
      )).status,
      404,
    );
    const stored = await draftOf(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PROPOSED);
  }));

Deno.test("a member without draft edit permission cannot undo the draft", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "sec-edit-member", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await editedOnce(
      fixture,
      person,
      "sec-edit-member-flow",
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set role = 'developer'
        where organization_id = $1 and principal_id = $2`,
      [seed.organizationId, seed.principalId],
    );
    assertEquals(
      (await refusal(
        await send(
          fixture,
          person,
          "POST",
          `/v1/workflows/${workflowId}/versions/${draft.id}/undo`,
          { ifMatch: draft.version },
        ),
      )).status,
      403,
    );
    const stored = await draftOf(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PROPOSED);
  }));
