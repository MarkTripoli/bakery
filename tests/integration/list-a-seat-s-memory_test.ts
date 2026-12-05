import { assert, assertEquals } from "@std/assert";
import { closeWorkerOrganization } from "../helpers/worker-execution.ts";
import {
  apiCall,
  expectJson,
  presetBudgetEnv,
} from "../helpers/fixed-coding-preset.ts";
import { addMember, api } from "../helpers/run-requests.ts";
import {
  promote,
  seedSourceVersion,
  startSeatTeam,
} from "../helpers/seat-memory.ts";
import type { WorkerFixture } from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

type Page = {
  items: {
    id: string;
    seat: string;
    body: string;
    sourceStepKey: string | null;
    source: { taskId: string; artifactName: string; versionNumber: number };
    run: { label: string; stepName: string; stepId: string | null } | null;
  }[];
  nextCursor: string | null;
  totalCurrent: number;
  maxCurrent: number;
};

type StepPage = {
  items: {
    id: string;
    seatMemory: {
      given: number;
      leftOut: number;
      workflowId: string;
      seatKey: string;
    } | null;
  }[];
};

const routeTest = (
  name: string,
  body: (fixture: WorkerFixture) => Promise<void>,
) =>
  Deno.test({
    name,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () => withWorkerFixture(body, { env: presetBudgetEnv }),
  });

async function teamWithMemory(fixture: WorkerFixture, count: number) {
  const team = await startSeatTeam(fixture);
  const start = Date.parse("2026-02-01T00:00:00.000Z");
  for (let n = 0; n < count; n += 1) {
    const result = await promote(
      fixture,
      team,
      await seedSourceVersion(fixture, {
        taskId: team.taskId,
        runId: team.runId,
        stepKey: "team@1.writer",
        body: `Writer lesson ${n}.`,
      }),
      "team.writer",
    );
    assert(result.kind === "completed", JSON.stringify(result));
    await fixture.pgDatabase.query(
      `update bakery.seat_memory_entries set created_at = $3
        where organization_id = $1 and id = $2`,
      [
        fixture.organizationId,
        (result.output as { memoryId: string }).memoryId,
        new Date(start + n * 1000),
      ],
    );
  }
  await promote(
    fixture,
    team,
    await seedSourceVersion(fixture, {
      taskId: team.taskId,
      runId: team.runId,
      stepKey: "team@2.reviewer",
      body: "Reviewer lesson.",
    }),
    "team.reviewer",
  );
  return team;
}

const memoryPath = (workflowId: string, seat: string, query = "") =>
  `/v1/workflows/${workflowId}/seats/${seat}/memory${query}`;

routeTest(
  "the seat memory list pages newest first by cursor and holds only that seat",
  async (fixture) => {
    const team = await teamWithMemory(fixture, 5);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = cursor === null
        ? "?limit=2"
        : `?limit=2&cursor=${encodeURIComponent(cursor)}`;
      const page: Page = await expectJson<Page>(
        await apiCall(
          fixture,
          fixture,
          "GET",
          memoryPath(team.workflowId, "team.writer", query),
        ),
        200,
      );
      assert(page.items.length <= 2);
      for (const item of page.items) {
        assertEquals(item.seat, "team.writer");
        assertEquals(item.sourceStepKey, "team@1.writer");
      }
      seen.push(...page.items.map((item) => item.body));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    assertEquals(pages, 3);
    assertEquals(seen, [4, 3, 2, 1, 0].map((n) => `Writer lesson ${n}.`));
  },
);

routeTest("a cursor from another seat's list is refused", async (fixture) => {
  const team = await teamWithMemory(fixture, 3);
  const first = await expectJson<Page>(
    await apiCall(
      fixture,
      fixture,
      "GET",
      memoryPath(team.workflowId, "team.writer", "?limit=1"),
    ),
    200,
  );
  assert(first.nextCursor !== null);
  const crossed = await apiCall(
    fixture,
    fixture,
    "GET",
    memoryPath(
      team.workflowId,
      "team.reviewer",
      `?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
    ),
  );
  assertEquals(crossed.status, 400, await crossed.clone().text());
});

routeTest(
  "a viewer and a developer may both list a seat's memory",
  async (fixture) => {
    const team = await teamWithMemory(fixture, 1);
    const viewer = await addMember(fixture, "Vee", "viewer");
    const viewed = await api(
      fixture,
      viewer.cookie,
      "GET",
      memoryPath(team.workflowId, "team.writer"),
    );
    assertEquals(viewed.status, 200, await viewed.clone().text());
    const developer = await addMember(fixture, "Dev", "developer");
    const allowed = await api(
      fixture,
      developer.cookie,
      "GET",
      memoryPath(team.workflowId, "team.writer"),
    );
    assertEquals(allowed.status, 200, await allowed.clone().text());
  },
);

routeTest(
  "another organization sees no workflow and no memory, and an unknown seat reads as not found",
  async (fixture) => {
    const team = await teamWithMemory(fixture, 1);
    const suffix = crypto.randomUUID();
    const created = await expectJson<{ id: string }>(
      await apiCall(fixture, fixture, "POST", "/v1/organizations", {
        body: { name: `Tenant B ${suffix}`, slug: `tenant-b-${suffix}` },
      }),
      201,
    );
    try {
      const crossed = await apiCall(
        fixture,
        { ...fixture, organizationId: created.id },
        "GET",
        memoryPath(team.workflowId, "team.writer"),
      );
      assertEquals(crossed.status, 404, await crossed.clone().text());
      const nameless = await apiCall(
        fixture,
        fixture,
        "GET",
        memoryPath(team.workflowId, "Not A Seat"),
      );
      assertEquals(nameless.status, 404, await nameless.clone().text());
      const missing = await apiCall(
        fixture,
        fixture,
        "GET",
        memoryPath(crypto.randomUUID(), "team.writer"),
      );
      assertEquals(missing.status, 404, await missing.clone().text());
    } finally {
      await closeWorkerOrganization(fixture.pgDatabase, created.id);
    }
  },
);

routeTest(
  "a seat memory page counts every current entry and names each source and run",
  async (fixture) => {
    const team = await teamWithMemory(fixture, 3);
    const page = await expectJson<Page>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        memoryPath(team.workflowId, "team.writer", "?limit=1"),
      ),
      200,
    );
    assertEquals(page.items.length, 1);
    assertEquals(page.totalCurrent, 3);
    assertEquals(page.maxCurrent, 100);
    const [item] = page.items;
    assert(item !== undefined);
    const stepId = (await fixture.pgDatabase.query<{ id: string }>(
      `select id from bakery.run_steps
        where organization_id = $1 and run_id = $2 and step_key = $3
        order by iteration desc, id desc limit 1`,
      [fixture.organizationId, team.runId, "team@1.writer"],
    )).rows[0]?.id ?? null;
    assertEquals(item.source.taskId, team.taskId);
    assert(
      item.source.artifactName.startsWith("seat memory source "),
      item.source.artifactName,
    );
    assertEquals(item.source.versionNumber, 1);
    assertEquals(item.run, {
      label: "Run 1",
      stepName: "team@1.writer",
      stepId,
    });
    const reviewer = await expectJson<Page>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        memoryPath(team.workflowId, "team.reviewer"),
      ),
      200,
    );
    assertEquals(reviewer.totalCurrent, 1);
  },
);

routeTest(
  "a run step says how much seat memory it was given, and null when it got none",
  async (fixture) => {
    const team = await teamWithMemory(fixture, 1);
    const given = (await fixture.pgDatabase.query<
      { id: string; given: boolean }
    >(
      `insert into bakery.run_steps (
         organization_id, run_id, step_key, position, iteration, status,
         input, dispatch
       ) values
         ($1, $2, 'team@1.writer', 1, 0, 'pending', '{}'::jsonb,
          jsonb_build_object('seatMemory', $3::jsonb)),
         ($1, $2, 'team@2.reviewer', 2, 0, 'pending', '{}'::jsonb, null)
       returning id, dispatch is not null as "given"`,
      [
        fixture.organizationId,
        team.runId,
        JSON.stringify({
          seat: "team.writer",
          entries: [
            { entryId: crypto.randomUUID(), wording: "One." },
            { entryId: crypto.randomUUID(), wording: "Two." },
          ],
          omitted: 3,
        }),
      ],
    )).rows.find((row) => row.given)?.id;
    assert(given !== undefined, "the run has no step to give memory to");
    const steps = await expectJson<StepPage>(
      await apiCall(
        fixture,
        fixture,
        "GET",
        `/v1/runs/${team.runId}/steps?limit=100`,
      ),
      200,
    );
    const without = new Set(
      (await fixture.pgDatabase.query<{ id: string }>(
        `select id from bakery.run_steps
          where organization_id = $1 and run_id = $2
            and not coalesce(dispatch ? 'seatMemory', false)`,
        [fixture.organizationId, team.runId],
      )).rows.map((row) => row.id),
    );
    assertEquals(
      steps.items.find((step) => step.id === given)?.seatMemory,
      {
        given: 2,
        leftOut: 3,
        workflowId: team.workflowId,
        seatKey: "team.writer",
      },
    );
    for (const step of steps.items) {
      if (without.has(step.id)) assertEquals(step.seatMemory, null);
    }
  },
);
