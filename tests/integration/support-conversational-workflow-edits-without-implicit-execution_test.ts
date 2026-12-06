import { assert, assertEquals } from "@std/assert";
import {
  type Seed,
  seedOrganization,
  sendMessage,
} from "../helpers/coordinator-turns.ts";
import {
  claimNextTurn,
  processNextConversationTurn,
} from "../../apps/server/src/modules/conversation/turn-runtime.ts";
import { holdRow, raceInOrder } from "../helpers/lock-race.ts";
import type { CoordinatorTurnInput } from "../../apps/server/src/modules/conversation/coordinator.ts";
import {
  agentToken,
  countRows,
  currentDraft,
  type Draft,
  factsFor,
  json,
  latestProposal,
  type Proposal,
  PROPOSED,
  publish,
  PUBLISHABLE,
  refusal,
  runExecutorTurn,
  seedWaitingProposal,
  seedWorkflowDraft,
  send,
  type Who,
  withFixture,
} from "../helpers/definition-authoring.ts";

type ChangeSummary = {
  stepsAdded: string[];
  stepsRemoved: string[];
  stepsChanged: string[];
  diagnostics: {
    valid: boolean;
    errors: { path: string; code: string }[];
  };
};

type EditProposal = {
  id: string;
  workflowId: string;
  draftId: string;
  baseDraftVersion: number;
  conversationId: string | null;
  turnId: string | null;
  definition: unknown;
  changeSummary: ChangeSummary;
  status: string;
  proposedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  appliedDraftVersion: number | null;
  version: number;
};

type Fixture = Parameters<Parameters<typeof withFixture>[0]>[0];

const INVALID = Object.freeze({
  kind: "fixed",
  steps: [{ id: "broken", uses: "workflow.not_registered" }],
});

function propose(
  fixture: Fixture,
  who: Who,
  workflowId: string,
  body: Record<string, unknown>,
) {
  return send(
    fixture,
    who,
    "POST",
    `/v1/workflows/${workflowId}/edit-proposals`,
    {
      body,
    },
  );
}

function decide(
  fixture: Fixture,
  who: Who,
  proposal: { id: string; version: number },
  decision: "approve" | "reject",
) {
  return send(
    fixture,
    who,
    "POST",
    `/v1/workflow-edit-proposals/${proposal.id}/decisions`,
    { body: { decision }, ifMatch: proposal.version },
  );
}

async function draftRow(fixture: Fixture, workflowId: string) {
  const row = await fixture.pgDatabase.query<
    { version: number; definition: unknown }
  >(
    `select version, definition from bakery.workflow_drafts where workflow_id = $1`,
    [workflowId],
  );
  return row.rows[0];
}

async function nothingRan(
  fixture: Fixture,
  organizationId: string,
  workflowId: string,
) {
  assertEquals(
    await countRows(
      fixture,
      `select count(*)::text as count from bakery.workflow_runs
        where organization_id = $1`,
      [organizationId],
    ),
    0,
  );
  assertEquals(
    await countRows(
      fixture,
      `select count(*)::text as count from bakery.workflow_versions
        where organization_id = $1 and workflow_id = $2`,
      [organizationId, workflowId],
    ),
    0,
  );
  assertEquals(
    await countRows(
      fixture,
      `select count(*)::text as count from bakery.workflow_definitions
        where organization_id = $1 and id = $2
          and active_version_id is not null`,
      [organizationId, workflowId],
    ),
    0,
  );
}

Deno.test("propose validates against the current draft, records the diff and diagnostics, and never writes the draft", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-propose", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-propose-flow",
    );

    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
        conversationId: seed.conversationId,
      }),
      201,
    );
    assertEquals(proposal.status, "proposed");
    assertEquals(proposal.workflowId, workflowId);
    assertEquals(proposal.draftId, draft.id);
    assertEquals(proposal.baseDraftVersion, draft.version);
    assertEquals(proposal.conversationId, seed.conversationId);
    assertEquals(proposal.proposedBy, seed.principalId);
    assertEquals(proposal.changeSummary.stepsAdded, ["proposed"]);
    assertEquals(proposal.changeSummary.stepsRemoved, ["first"]);
    assertEquals(proposal.changeSummary.diagnostics.valid, true);

    const invalid = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: INVALID,
      }),
      201,
    );
    assertEquals(invalid.changeSummary.diagnostics.valid, false);
    assert(invalid.changeSummary.diagnostics.errors.length > 0);

    const stored = await draftRow(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PUBLISHABLE);

    const read = await json<EditProposal>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflow-edit-proposals/${proposal.id}`,
      ),
      200,
    );
    assertEquals(read.id, proposal.id);
    const page = await json<
      { items: EditProposal[]; nextCursor: string | null }
    >(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/edit-proposals?limit=1`,
      ),
      200,
    );
    assertEquals(page.items.map((item) => item.id), [proposal.id]);
    assert(page.nextCursor);
    const next = await json<
      { items: EditProposal[]; nextCursor: string | null }
    >(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/edit-proposals?limit=1&cursor=${
          encodeURIComponent(page.nextCursor)
        }`,
      ),
      200,
    );
    assertEquals(next.items.map((item) => item.id), [invalid.id]);
    assertEquals(next.nextCursor, null);

    const facts = await factsFor(fixture, seed.organizationId, proposal.id);
    assertEquals(facts.audits, ["workflowEditProposals.create"]);
    assertEquals(facts.events, ["workflowEditProposal.proposed"]);
  }));

Deno.test("a proposal on a stale base draft version is refused", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-stale", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-stale-flow",
    );
    const refused = await refusal(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version + 1,
        definition: PROPOSED,
      }),
    );
    assertEquals(refused, { status: 412, code: "PRECONDITION_FAILED" });
    assertEquals(
      await countRows(
        fixture,
        `select count(*)::text as count from bakery.workflow_edit_proposals
          where organization_id = $1`,
        [seed.organizationId],
      ),
      0,
    );
  }));

Deno.test("a locked preset workflow refuses a proposal", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-locked", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-locked-flow",
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_definitions set origin_kind = 'catalog'
        where organization_id = $1 and id = $2`,
      [seed.organizationId, workflowId],
    );
    const response = await propose(fixture, person, workflowId, {
      baseDraftVersion: draft.version,
      definition: PROPOSED,
    });
    const text = await response.text();
    assertEquals(response.status, 409, text);
    assertEquals(JSON.parse(text).reason, "workflow_locked");
  }));

Deno.test("approve applies through the draft write, bumps the draft version and runs, publishes and activates nothing", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-approve", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-approve-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    await nothingRan(fixture, seed.organizationId, workflowId);

    const applied = await json<EditProposal>(
      await decide(fixture, person, proposal, "approve"),
      200,
    );
    assertEquals(applied.status, "applied");
    assertEquals(applied.decidedBy, seed.principalId);
    assert(applied.decidedAt);
    assertEquals(applied.version, proposal.version + 1);
    assertEquals(applied.appliedDraftVersion, draft.version + 1);

    const after = await currentDraft(fixture, seed, workflowId);
    assertEquals(after.id, draft.id);
    assertEquals(after.version, draft.version + 1);
    assertEquals((await draftRow(fixture, workflowId)).definition, PROPOSED);

    const draftFacts = await factsFor(fixture, seed.organizationId, draft.id);
    assert(draftFacts.audits.includes("workflowVersions.update"));
    const facts = await factsFor(fixture, seed.organizationId, proposal.id);
    assertEquals(facts.audits, [
      "workflowEditProposals.create",
      "workflowEditProposalDecisions.create",
    ]);
    assertEquals(facts.events, [
      "workflowEditProposal.proposed",
      "workflowEditProposal.decided",
    ]);
    const decision = await fixture.pgDatabase.query<
      { principal_id: string; details: Record<string, unknown> }
    >(
      `select principal_id, details from bakery.audit_events
        where organization_id = $1 and resource_id = $2
          and operation = 'workflowEditProposalDecisions.create'`,
      [seed.organizationId, proposal.id],
    );
    assertEquals(decision.rows[0].principal_id, seed.principalId);
    assertEquals(decision.rows[0].details.decision, "approve");

    await nothingRan(fixture, seed.organizationId, workflowId);

    const again = await refusal(
      await decide(fixture, person, applied, "approve"),
    );
    assertEquals(again, { status: 409, code: "STATE_CONFLICT" });
  }));

Deno.test("a draft edited after the proposal makes approve conflict and leaves the draft untouched", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-race", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-race-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    const concurrent = {
      kind: "fixed",
      steps: [{ id: "other", uses: "workflow.noop" }],
    };
    const edited = await json<{ version: number }>(
      await send(
        fixture,
        person,
        "PATCH",
        `/v1/workflows/${workflowId}/versions/${draft.id}`,
        { body: { definition: concurrent }, ifMatch: draft.version },
      ),
      200,
    );

    const refused = await refusal(
      await decide(fixture, person, proposal, "approve"),
    );
    assertEquals(refused, { status: 412, code: "PRECONDITION_FAILED" });
    const stored = await draftRow(fixture, workflowId);
    assertEquals(stored.version, edited.version);
    assertEquals(stored.definition, concurrent);
    const unchanged = await json<EditProposal>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflow-edit-proposals/${proposal.id}`,
      ),
      200,
    );
    assertEquals(unchanged.status, "proposed");
    assertEquals(unchanged.version, proposal.version);
  }));

Deno.test("a member without draft edit permission can neither propose nor approve", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-member", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-member-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set role = 'developer'
        where organization_id = $1 and principal_id = $2`,
      [seed.organizationId, seed.principalId],
    );

    assertEquals(
      (await refusal(
        await propose(fixture, person, workflowId, {
          baseDraftVersion: draft.version,
          definition: PROPOSED,
        }),
      )).status,
      403,
    );
    assertEquals(
      (await refusal(await decide(fixture, person, proposal, "approve")))
        .status,
      403,
    );
    assertEquals(
      (await refusal(await decide(fixture, person, proposal, "reject"))).status,
      403,
    );
    const stored = await draftRow(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PUBLISHABLE);
  }));

Deno.test("reject records the decision and leaves the draft untouched", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-reject", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-reject-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    const rejected = await json<EditProposal>(
      await decide(fixture, person, proposal, "reject"),
      200,
    );
    assertEquals(rejected.status, "rejected");
    assertEquals(rejected.decidedBy, seed.principalId);
    assertEquals(rejected.appliedDraftVersion, null);
    const stored = await draftRow(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PUBLISHABLE);
    await nothingRan(fixture, seed.organizationId, workflowId);
  }));

Deno.test("an agent may propose an edit but can neither approve nor reject it", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-agent", {
      role: "admin",
    });
    const person = { seed };
    const agent = { seed, agent: await agentToken(fixture, seed) };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-agent-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, agent, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    assertEquals(proposal.proposedBy, agent.agent.principalId);
    for (const decision of ["approve", "reject"] as const) {
      assertEquals(
        await refusal(await decide(fixture, agent, proposal, decision)),
        { status: 403, code: "AUTH_FORBIDDEN" },
      );
    }
    const unchanged = (await fixture.pgDatabase.query<
      { status: string; version: number; decided_by: string | null }
    >(
      `select status, version, decided_by from bakery.workflow_edit_proposals
        where id = $1`,
      [proposal.id],
    )).rows[0];
    assertEquals(unchanged, {
      status: "proposed",
      version: proposal.version,
      decided_by: null,
    });
    const stored = await draftRow(fixture, workflowId);
    assertEquals(stored.version, draft.version);
    assertEquals(stored.definition, PUBLISHABLE);
    await nothingRan(fixture, seed.organizationId, workflowId);
  }));

type DraftRevision = {
  id: string;
  workflowId: string;
  draftId: string;
  draftVersion: number;
  definition: unknown;
  digest: string;
  writtenBy: string;
  replacedBy: string;
  replacedAt: string;
  originKind: string;
  originProposalId: string | null;
  originConversationId: string | null;
};

type RevisionPage = { items: DraftRevision[]; nextCursor: string | null };

type VersionOrigin = {
  status: string;
  originKind: string | null;
  originProposalId: string | null;
  originConversationId: string | null;
};

async function draftOrigin(fixture: Fixture, who: Who, workflowId: string) {
  const page = await json<{ items: VersionOrigin[] }>(
    await send(fixture, who, "GET", `/v1/workflows/${workflowId}/versions`),
    200,
  );
  const draft = page.items.find((item) => item.status === "draft");
  assert(draft, "no draft");
  return {
    originKind: draft.originKind,
    originProposalId: draft.originProposalId,
    originConversationId: draft.originConversationId,
  };
}

function saveDraft(
  fixture: Fixture,
  who: Who,
  workflowId: string,
  draft: { id: string; version: number },
  definition: unknown,
) {
  return send(
    fixture,
    who,
    "PATCH",
    `/v1/workflows/${workflowId}/versions/${draft.id}`,
    { body: { definition }, ifMatch: draft.version },
  );
}

function undo(
  fixture: Fixture,
  who: Who,
  workflowId: string,
  draft: { id: string; version: number },
) {
  return send(
    fixture,
    who,
    "POST",
    `/v1/workflows/${workflowId}/versions/${draft.id}/undo`,
    { ifMatch: draft.version },
  );
}

const THIRD = Object.freeze({
  kind: "fixed",
  steps: [{ id: "third", uses: "workflow.noop" }],
});

Deno.test("the draft keeps every replaced revision, newest first, in keyset pages", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-history", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-history-flow",
    );
    const second = await json<{ id: string; version: number }>(
      await saveDraft(fixture, person, workflowId, draft, PROPOSED),
      200,
    );
    await json(
      await saveDraft(fixture, person, workflowId, second, THIRD),
      200,
    );

    const page = await json<RevisionPage>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/draft-revisions?limit=1`,
      ),
      200,
    );
    assertEquals(page.items.map((item) => item.draftVersion), [2]);
    assertEquals(page.items[0].definition, PROPOSED);
    assertEquals(page.items[0].draftId, draft.id);
    assertEquals(page.items[0].writtenBy, seed.principalId);
    assertEquals(page.items[0].replacedBy, seed.principalId);
    assertEquals(page.items[0].originKind, "person");
    assertEquals(page.items[0].originProposalId, null);
    assertEquals(page.items[0].originConversationId, null);
    assert(page.nextCursor);
    const next = await json<RevisionPage>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/draft-revisions?limit=1&cursor=${
          encodeURIComponent(page.nextCursor)
        }`,
      ),
      200,
    );
    assertEquals(next.items.map((item) => item.draftVersion), [1]);
    assertEquals(next.items[0].definition, PUBLISHABLE);
    assertEquals(next.nextCursor, null);
  }));

Deno.test("undo restores the revision an approved proposal replaced, through the draft compare-and-set, with attribution", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-undo", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-undo-flow",
    );
    const nothing = await response(undo(fixture, person, workflowId, draft));
    assertEquals(nothing.status, 409, nothing.text);
    assertEquals(JSON.parse(nothing.text).reason, "draft_nothing_to_undo");

    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    assertEquals(await draftOrigin(fixture, person, workflowId), {
      originKind: "person",
      originProposalId: null,
      originConversationId: null,
    });
    await json(await decide(fixture, person, proposal, "approve"), 200);
    assertEquals((await draftRow(fixture, workflowId)).definition, PROPOSED);
    assertEquals(await draftOrigin(fixture, person, workflowId), {
      originKind: "edit_proposal",
      originProposalId: proposal.id,
      originConversationId: null,
    });

    assertEquals(
      await refusal(await undo(fixture, person, workflowId, draft)),
      { status: 412, code: "PRECONDITION_FAILED" },
    );
    assertEquals((await draftRow(fixture, workflowId)).definition, PROPOSED);

    const restored = await json<{ id: string; version: number }>(
      await undo(fixture, person, workflowId, {
        id: draft.id,
        version: draft.version + 1,
      }),
      200,
    );
    assertEquals(restored.id, draft.id);
    assertEquals(restored.version, draft.version + 2);
    assertEquals((await draftRow(fixture, workflowId)).definition, PUBLISHABLE);
    const history = await json<RevisionPage>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/draft-revisions?limit=1`,
      ),
      200,
    );
    assertEquals(history.items[0].definition, PROPOSED);
    assertEquals(history.items[0].originKind, "edit_proposal");
    assertEquals(history.items[0].originProposalId, proposal.id);
    assertEquals(history.items[0].writtenBy, seed.principalId);

    const audit = await fixture.pgDatabase.query<
      { principal_id: string; details: Record<string, unknown> }
    >(
      `select principal_id, details from bakery.audit_events
        where organization_id = $1 and resource_id = $2
          and operation = 'workflowDraftUndos.create'`,
      [seed.organizationId, draft.id],
    );
    assertEquals(audit.rows.length, 1);
    assertEquals(audit.rows[0].principal_id, seed.principalId);
    assertEquals(audit.rows[0].details.restoredDraftVersion, draft.version);
    assertEquals(audit.rows[0].details.replacedDraftVersion, draft.version + 1);
    await nothingRan(fixture, seed.organizationId, workflowId);
    await json(await publish(fixture, person, workflowId, restored), 200);
    const published = await json<{ items: VersionOrigin[] }>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/versions`,
      ),
      200,
    );
    assertEquals(
      published.items.map((item) => [
        item.status,
        item.originKind,
        item.originProposalId,
        item.originConversationId,
      ]),
      [["published", null, null, null]],
    );
  }));

Deno.test("a locked source refuses a proposal's approval and names the organization's copy", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-copy", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWorkflowDraft(
      fixture,
      person,
      "edit-copy-flow",
    );
    const proposal = await json<EditProposal>(
      await propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
      201,
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_definitions set origin_kind = 'catalog'
        where organization_id = $1 and id = $2`,
      [seed.organizationId, workflowId],
    );
    const withoutCopy = await response(
      decide(fixture, person, proposal, "approve"),
    );
    assertEquals(withoutCopy.status, 409, withoutCopy.text);
    assertEquals(JSON.parse(withoutCopy.text).reason, "workflow_locked");
    assertEquals(JSON.parse(withoutCopy.text).existingResourceId, undefined);

    const copy = await json<{ id: string; origin: { kind: string } }>(
      await send(fixture, person, "POST", `/v1/workflows/${workflowId}/copy`, {
        body: {
          slug: "edit-copy-mine",
          name: "Mine",
          description: "",
          sourceVersionId: draft.id,
        },
      }),
      201,
    );
    assertEquals(copy.origin.kind, "copy");
    const refused = await response(
      decide(fixture, person, proposal, "approve"),
    );
    assertEquals(refused.status, 409, refused.text);
    assertEquals(JSON.parse(refused.text).reason, "workflow_locked");
    assertEquals(JSON.parse(refused.text).existingResourceId, copy.id);
    const proposed = await response(
      propose(fixture, person, workflowId, {
        baseDraftVersion: draft.version,
        definition: PROPOSED,
      }),
    );
    assertEquals(JSON.parse(proposed.text).existingResourceId, copy.id);
    assertEquals((await draftRow(fixture, workflowId)).definition, PUBLISHABLE);
    assertEquals(
      (await draftRow(fixture, workflowId)).version,
      draft.version,
    );
  }));

async function response(pending: Promise<Response>) {
  const settled = await pending;
  return { status: settled.status, text: await settled.text() };
}

Deno.test("a revision an accepted definition proposal wrote names that proposal and its conversation", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-origin", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft, proposal } = await seedWaitingProposal(
      fixture,
      seed,
    );
    await json(
      await send(
        fixture,
        person,
        "POST",
        `/v1/workflow-definition-proposals/${proposal.id}/decisions`,
        { body: { decision: "accept" }, ifMatch: proposal.version },
      ),
      200,
    );
    const accepted = await currentDraft(fixture, seed, workflowId);
    assertEquals(accepted.version, draft.version + 1);
    assertEquals(await draftOrigin(fixture, person, workflowId), {
      originKind: "definition_proposal",
      originProposalId: proposal.id,
      originConversationId: seed.conversationId,
    });
    await json(
      await saveDraft(fixture, person, workflowId, accepted, THIRD),
      200,
    );
    const page = await json<RevisionPage>(
      await send(
        fixture,
        person,
        "GET",
        `/v1/workflows/${workflowId}/draft-revisions`,
      ),
      200,
    );
    assertEquals(page.items.map((item) => item.originKind), [
      "definition_proposal",
      "definition_proposal",
    ]);
    assertEquals(page.items[0].originProposalId, proposal.id);
    assertEquals(page.items[0].originConversationId, seed.conversationId);
    assertEquals(page.items[0].writtenBy, seed.principalId);
    assert(page.items[1].originProposalId !== proposal.id);
    assertEquals(
      (await draftOrigin(fixture, person, workflowId)).originKind,
      "person",
    );
  }));

async function turnWithMidTurnWork(
  fixture: Fixture,
  seed: Seed,
  workflowId: string,
  midTurn: () => Promise<unknown>,
): Promise<CoordinatorTurnInput["workflowDrafts"]> {
  let opened: CoordinatorTurnInput["workflowDrafts"] = [];
  await runExecutorTurn(fixture, seed, {
    execute: async (input) => {
      opened = input.workflowDrafts;
      await midTurn();
      return {
        status: "completed",
        effects: [{
          type: "definitionProposal",
          workflowId,
          name: "Proposed flow",
          definition: PROPOSED,
        }],
      };
    },
  });
  return opened;
}

const TYPED = Object.freeze({
  kind: "fixed",
  steps: [{ id: "typed", uses: "workflow.noop" }],
});

function editDraft(
  fixture: Fixture,
  who: Who,
  workflowId: string,
  draft: Draft,
) {
  return send(
    fixture,
    who,
    "PATCH",
    `/v1/workflows/${workflowId}/versions/${draft.id}`,
    { body: { definition: TYPED }, ifMatch: draft.version },
  );
}

function acceptDefinition(fixture: Fixture, who: Who, proposal: Proposal) {
  return send(
    fixture,
    who,
    "POST",
    `/v1/workflow-definition-proposals/${proposal.id}/decisions`,
    { body: { decision: "accept" }, ifMatch: proposal.version },
  );
}

Deno.test("a coordinator turn is bound to the draft it opened, so accepting never overwrites an edit made while it ran", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-mid-turn", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    const opened = await turnWithMidTurnWork(
      fixture,
      seed,
      workflowId,
      async () =>
        await json(await editDraft(fixture, person, workflowId, draft), 200),
    );
    assertEquals(opened, [{
      workflowId,
      name: "Proposed flow",
      draftVersion: draft.version,
      definition: PUBLISHABLE,
    }]);
    const proposal = await latestProposal(fixture, seed);
    assertEquals(proposal.baseDraftVersion, draft.version);
    assertEquals(
      proposal.stepChanges?.map((change) => [change.stepId, change.change]),
      [["proposed", "added"], ["first", "removed"]],
    );
    assertEquals(
      await refusal(await acceptDefinition(fixture, person, proposal)),
      { status: 412, code: "PRECONDITION_FAILED" },
    );
    assertEquals((await draftRow(fixture, workflowId)).definition, TYPED);
  }));

Deno.test("a proposal made against a draft published while its turn ran is superseded and cannot overwrite the next draft", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-mid-publish", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    await turnWithMidTurnWork(fixture, seed, workflowId, async () => {
      await json(await publish(fixture, person, workflowId, draft), 200);
      await json(
        await send(
          fixture,
          person,
          "POST",
          `/v1/workflows/${workflowId}/versions`,
          { body: { definition: TYPED } },
        ),
        201,
      );
    });
    const proposal = await latestProposal(fixture, seed);
    assertEquals(
      [proposal.state, proposal.supersededByVersionId],
      ["superseded", draft.id],
    );
    assertEquals(
      await refusal(await acceptDefinition(fixture, person, proposal)),
      { status: 409, code: "STATE_CONFLICT" },
    );
    assertEquals(await draftRow(fixture, workflowId), {
      version: draft.version,
      definition: TYPED,
    });
  }));

Deno.test("a proposal made against a published workflow is superseded when a newer version is published while its turn ran", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-mid-republish", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    await json(await publish(fixture, person, workflowId, draft), 200);
    let newer = "";
    const opened = await turnWithMidTurnWork(
      fixture,
      seed,
      workflowId,
      async () => {
        const next = await json<Draft>(
          await send(
            fixture,
            person,
            "POST",
            `/v1/workflows/${workflowId}/versions`,
            { body: { definition: TYPED } },
          ),
          201,
        );
        newer = next.id;
        await json(await publish(fixture, person, workflowId, next), 200);
      },
    );
    assertEquals(
      opened.map((entry) => [entry.draftVersion, entry.definition]),
      [[null, PUBLISHABLE]],
    );
    const proposal = await latestProposal(fixture, seed);
    assertEquals(
      [proposal.state, proposal.supersededByVersionId],
      ["superseded", newer],
    );
    assertEquals(
      await refusal(await acceptDefinition(fixture, person, proposal)),
      { status: 409, code: "STATE_CONFLICT" },
    );
  }));

Deno.test("a turn claimed again after its lease expired keeps the draft it first opened", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-reclaim", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    assertEquals(
      (await sendMessage(fixture, seed, "agent_request", "refine it")).status,
      201,
    );
    const claim = () =>
      claimNextTurn(fixture.runtimePgDatabase, {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leaseMs: 1,
      });
    const first = await claim();
    assert(first.kind === "claimed", first.kind);
    await json(await editDraft(fixture, person, workflowId, draft), 200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await claim();
    assert(second.kind === "claimed", second.kind);
    assertEquals(second.turnId, first.turnId);
    const stored = await fixture.pgDatabase.query<
      { opened_workflow_drafts: { draftVersion: number }[] }
    >(
      `select opened_workflow_drafts from bakery.conversation_turns where id = $1`,
      [first.turnId],
    );
    assertEquals(
      stored.rows[0].opened_workflow_drafts.map((opened) =>
        opened.draftVersion
      ),
      [draft.version],
    );
  }));

Deno.test("publishing while a replying turn proposes a change lets both finish (#39)", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-publish-race", {
      role: "admin",
    });
    const person = { seed };
    const { workflowId, draft } = await seedWaitingProposal(fixture, seed);
    const hold = await holdRow(
      fixture.pgDatabase,
      `select 1 from bakery.workflow_drafts
        where organization_id = $1 and workflow_id = $2 for update`,
      [seed.organizationId, workflowId],
    );
    const [published, turn] = await raceInOrder(
      fixture.pgDatabase,
      hold,
      () => publish(fixture, person, workflowId, draft),
      () =>
        runExecutorTurn(fixture, seed, {
          execute: () =>
            Promise.resolve({
              status: "completed",
              effects: [
                { type: "reply", body: "I changed it." },
                {
                  type: "definitionProposal",
                  workflowId,
                  name: "Proposed flow",
                  definition: PROPOSED,
                },
              ],
            }),
        }),
    );
    assert(published.status === "fulfilled", String(published));
    await json(published.value, 200);
    assert(
      turn.status === "fulfilled",
      String((turn as { reason?: unknown }).reason),
    );
    const proposal = await latestProposal(fixture, seed);
    assertEquals(
      [proposal.state, proposal.supersededByVersionId],
      ["superseded", draft.id],
    );
    assertEquals(
      await countRows(
        fixture,
        `select count(*)::text as count from bakery.conversation_turns
          where organization_id = $1 and status <> 'completed'`,
        [seed.organizationId],
      ),
      0,
    );
  }));

Deno.test("a turn claimed again follows the requester's current role (#39)", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-reclaim-role", {
      role: "admin",
    });
    const { draft } = await seedWaitingProposal(fixture, seed);
    assertEquals(
      (await sendMessage(fixture, seed, "agent_request", "refine it")).status,
      201,
    );
    const identity = {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
    };
    const first = await claimNextTurn(fixture.runtimePgDatabase, {
      ...identity,
      leaseMs: 1,
    });
    assert(first.kind === "claimed", first.kind);
    await moveToRole(fixture, seed, [
      "conversation:read",
      "message:read",
      "message:write",
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    let opened: CoordinatorTurnInput["workflowDrafts"] = [];
    await processNextConversationTurn({
      database: fixture.runtimePgDatabase,
      executor: {
        execute: (input) => {
          opened = input.workflowDrafts;
          return Promise.resolve({
            status: "completed",
            effects: [{ type: "noop" }],
          });
        },
      },
      leaseMs: 60_000,
      heartbeatMs: 100,
    }, identity);
    assertEquals(
      opened.map((entry) => [entry.draftVersion, entry.definition]),
      [[draft.version, null]],
    );
  }));

Deno.test("a re-claim under a narrower role keeps the unmasked draft it first pinned (#39)", () =>
  withFixture(async (fixture) => {
    const seed = await seedOrganization(fixture, "edit-reclaim-pin", {
      role: "admin",
    });
    const { draft } = await seedWaitingProposal(fixture, seed);
    assertEquals(
      (await sendMessage(fixture, seed, "agent_request", "refine it")).status,
      201,
    );
    const identity = {
      organizationId: seed.organizationId,
      conversationId: seed.conversationId,
    };
    const pinned = async (turnId: string) =>
      (await fixture.pgDatabase.query<
        {
          opened_workflow_drafts: {
            draftVersion: number;
            definition: unknown;
          }[];
        }
      >(
        `select opened_workflow_drafts from bakery.conversation_turns
          where organization_id = $1 and id = $2`,
        [seed.organizationId, turnId],
      )).rows[0].opened_workflow_drafts.map((opened) => [
        opened.draftVersion,
        opened.definition,
      ]);
    const first = await claimNextTurn(fixture.runtimePgDatabase, {
      ...identity,
      leaseMs: 1,
    });
    assert(first.kind === "claimed", first.kind);
    const unmasked = await pinned(first.turnId);
    assertEquals(
      unmasked.map(([version, definition]) => [version, definition !== null]),
      [[draft.version, true]],
    );
    await moveToRole(fixture, seed, [
      "conversation:read",
      "message:read",
      "message:write",
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await claimNextTurn(fixture.runtimePgDatabase, {
      ...identity,
      leaseMs: 1,
    });
    assert(second.kind === "claimed", second.kind);
    assertEquals(second.turnId, first.turnId);
    assertEquals(await pinned(first.turnId), unmasked);
    await new Promise((resolve) => setTimeout(resolve, 20));
    let opened: CoordinatorTurnInput["workflowDrafts"] = [];
    await processNextConversationTurn({
      database: fixture.runtimePgDatabase,
      executor: {
        execute: (input) => {
          opened = input.workflowDrafts;
          return Promise.resolve({
            status: "completed",
            effects: [{ type: "noop" }],
          });
        },
      },
      leaseMs: 60_000,
      heartbeatMs: 100,
    }, identity);
    assertEquals(
      opened.map((entry) => [entry.draftVersion, entry.definition]),
      [[draft.version, null]],
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships
          set role = 'admin', custom_role_id = null
        where organization_id = $1 and principal_id = $2`,
      [seed.organizationId, seed.principalId],
    );
    assertEquals(await pinned(first.turnId), unmasked);
  }));

async function moveToRole(
  fixture: Fixture,
  seed: Seed,
  permissions: readonly string[],
) {
  const role = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.organization_roles (
       organization_id, key, name, permissions, created_by_principal_id
     ) values ($1, 'narrower', 'Narrower', $2, $3) returning id`,
    [seed.organizationId, [...permissions], seed.principalId],
  );
  await fixture.pgDatabase.query(
    `update bakery.organization_memberships
        set role = 'guest', custom_role_id = $3
      where organization_id = $1 and principal_id = $2`,
    [seed.organizationId, seed.principalId, role.rows[0]!.id],
  );
}
