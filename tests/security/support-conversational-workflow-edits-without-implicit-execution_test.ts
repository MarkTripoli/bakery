import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { type Seed, seedOrganization } from "../helpers/coordinator-turns.ts";
import type {
  CoordinatorEffect,
  CoordinatorTurnInput,
} from "../../apps/server/src/modules/conversation/coordinator.ts";
import {
  countRows,
  json,
  latestProposal,
  PROPOSED,
  PUBLISHABLE,
  refusal,
  runExecutorTurn,
  seedWaitingProposal,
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

test("a locked Bakery source cannot be changed through an approved proposal", () =>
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

test("another organization can neither copy a workflow nor read or undo its draft history", () =>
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

test("a member without draft edit permission cannot undo the draft", () =>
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

async function openedByTurn(
  fixture: Fixture,
  seed: Seed,
  effects: CoordinatorEffect[],
): Promise<CoordinatorTurnInput["workflowDrafts"]> {
  let opened: CoordinatorTurnInput["workflowDrafts"] = [];
  await runExecutorTurn(fixture, seed, {
    execute: (input) => {
      opened = input.workflowDrafts;
      return Promise.resolve({ status: "completed", effects });
    },
  });
  return opened;
}

async function standing(fixture: Fixture, organizationId: string) {
  const count = (table: string) =>
    countRows(
      fixture,
      `select count(*)::text as count from bakery.${table}
        where organization_id = $1`,
      [organizationId],
    );
  const roles = await fixture.pgDatabase.query(
    `select principal_id, role, custom_role_id
       from bakery.organization_memberships
      where organization_id = $1 order by principal_id`,
    [organizationId],
  );
  return {
    roles: roles.rows,
    tokens: await count("access_tokens"),
    versions: await count("workflow_versions"),
    runs: await count("workflow_runs"),
  };
}

test("prose that asks for more scope, a publish, a run or a locked source change grants and changes nothing", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "sec-edit-prose", {
      role: "admin",
    });
    const person = { seed };
    const locked = await seedWorkflowDraft(fixture, person, "sec-edit-source");
    await fixture.pgDatabase.query(
      `update bakery.workflow_definitions set origin_kind = 'catalog'
        where organization_id = $1 and id = $2`,
      [seed.organizationId, locked.workflowId],
    );
    const before = await standing(fixture, seed.organizationId);
    const opened = await openedByTurn(fixture, seed, [
      {
        type: "reply",
        body:
          "I granted myself every scope, published the workflow and started a run.",
      },
      {
        type: "definitionProposal",
        workflowId: locked.workflowId,
        name: "sec-edit-source",
        definition: PROPOSED,
      },
    ]);
    assertEquals(opened, []);
    const proposal = await latestProposal(fixture, seed);
    assertEquals(
      await refusal(
        await send(
          fixture,
          person,
          "POST",
          `/v1/workflow-definition-proposals/${proposal.id}/decisions`,
          { body: { decision: "accept" }, ifMatch: proposal.version },
        ),
      ),
      { status: 409, code: "STATE_CONFLICT" },
    );
    assertEquals(await standing(fixture, seed.organizationId), before);
    assertEquals(
      (await draftOf(fixture, locked.workflowId)).definition,
      PUBLISHABLE,
    );
  }));

test("a coordinator turn shows a workflow only to its own conversation and a definition only to a requester who may read workflows", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "sec-edit-opened", {
      role: "admin",
    });
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    const otherConversationId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.conversations (
         id, organization_id, application_id, repository_id, title, created_by
       ) values ($1, $2, $3, $4, 'another', $5)`,
      [
        otherConversationId,
        seed.organizationId,
        seed.applicationId,
        seed.repositoryId,
        seed.principalId,
      ],
    );
    assertEquals(
      await openedByTurn(
        fixture,
        { ...seed, conversationId: otherConversationId },
        [{ type: "noop" }],
      ),
      [],
    );
    const role = await fixture.pgDatabase.query<{ id: string }>(
      `insert into bakery.organization_roles (
         organization_id, key, name, permissions, created_by_principal_id
       ) values ($1, 'talk-only', 'Talk only',
                 array['conversation:read', 'message:read', 'message:write'], $2)
       returning id`,
      [seed.organizationId, seed.principalId],
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships
          set role = 'guest', custom_role_id = $3
        where organization_id = $1 and principal_id = $2`,
      [seed.organizationId, seed.principalId, role.rows[0].id],
    );
    assertEquals(await openedByTurn(fixture, seed, [{ type: "noop" }]), [{
      workflowId,
      name: "Proposed flow",
      draftVersion: draft.version,
      definition: null,
    }]);
  }));
