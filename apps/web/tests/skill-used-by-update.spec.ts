import { expect, type Page, test } from "@playwright/test";
import { registerPageHealth } from "./helpers/page-health.ts";
import { uuid } from "./helpers/library-fixture.ts";
import { IDS, skillsFixture, versionId } from "./helpers/skills-fixture.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const PAGE = `/library/skills/${IDS.writingGuide}`;
const REVIEWER = uuid(601);
const PLANNER = uuid(604);
const CODER = uuid(605);
const WRITER = uuid(606);
const AT = "2026-11-20T10:00:00.000Z";

const usage = (
  kind: "agent" | "workflow",
  definitionId: string,
  name: string,
  versionUuid: string,
  revision: number,
  pinned: readonly number[],
) => ({
  kind,
  definitionId,
  definitionName: name,
  versionId: versionUuid,
  revision,
  skillVersionIds: pinned.map((number) => versionId(IDS.writingGuide, number)),
  createdAt: AT,
});

const USAGE = [
  usage("agent", REVIEWER, "Reviewer", uuid(611), 4, [1]),
  usage("agent", REVIEWER, "Reviewer", uuid(610), 2, [1]),
  usage("agent", PLANNER, "Planner", uuid(614), 5, [2]),
  usage("agent", CODER, "Coder", uuid(615), 1, [3]),
  usage("workflow", uuid(602), "Release", uuid(612), 2, [1]),
];

const WRITER_USAGE = usage("agent", WRITER, "Writer", uuid(616), 3, [1]);

type StubAgent = {
  id: string;
  name: string;
  activeVersionId: string;
  version: number;
  versions: { id: string; revision: number; pinned: number }[];
};

const agents = (): StubAgent[] => [
  {
    id: REVIEWER,
    name: "Reviewer",
    activeVersionId: uuid(611),
    version: 1,
    versions: [
      { id: uuid(610), revision: 2, pinned: 1 },
      { id: uuid(611), revision: 4, pinned: 1 },
    ],
  },
  {
    id: PLANNER,
    name: "Planner",
    activeVersionId: uuid(614),
    version: 1,
    versions: [{ id: uuid(614), revision: 5, pinned: 2 }],
  },
  {
    id: CODER,
    name: "Coder",
    activeVersionId: uuid(615),
    version: 1,
    versions: [{ id: uuid(615), revision: 1, pinned: 3 }],
  },
];

const writerAgent = (): StubAgent => ({
  id: WRITER,
  name: "Writer",
  activeVersionId: uuid(616),
  version: 1,
  versions: [{ id: uuid(616), revision: 3, pinned: 1 }],
});

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "https://bakery.example/problems/test",
    title: code,
    detail: code,
    status,
    code,
    retryable: status >= 500,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});

type Stub = {
  readonly created: {
    agentId: string;
    revision: number;
    config: Record<string, unknown>;
    key: string | undefined;
  }[];
  readonly activated: {
    agentId: string;
    versionId: string;
    ifMatch: string | null;
  }[];
  readonly moved: Set<string>;
};

type Failures = {
  readonly create?: { readonly [agentId: string]: number };
  readonly activate?: { readonly [agentId: string]: number };
};

const configOf = (pinned: number) => ({
  harness: "claude_code",
  skillBindings: { "writing-guide": versionId(IDS.writingGuide, pinned) },
});

async function stubAgents(
  page: Page,
  failures: Failures = {},
  withWriter = false,
): Promise<Stub> {
  const state = withWriter
    ? [...agents().slice(0, 2), writerAgent(), ...agents().slice(2)]
    : agents();
  const stub: Stub = { created: [], activated: [], moved: new Set() };
  const agentBody = (agent: StubAgent) => ({
    id: agent.id,
    slug: agent.name.toLowerCase(),
    name: agent.name,
    description: `${agent.name} does its work.`,
    activeVersionId: stub.moved.has(agent.id)
      ? uuid(999)
      : agent.activeVersionId,
    enabled: true,
    createdAt: AT,
    updatedAt: AT,
    version: agent.version,
  });
  const versionBody = (
    agent: StubAgent,
    row: StubAgent["versions"][number],
  ) => ({
    id: row.id,
    agentId: agent.id,
    revision: row.revision,
    config: configOf(row.pinned),
    digest: String(row.revision).padStart(2, "0").repeat(32),
    createdBy: uuid(1),
    createdAt: AT,
    updatedAt: AT,
    version: 1,
  });
  const agentOf = (url: URL) =>
    state.find((item) => item.id === url.pathname.split("/")[3]);
  await page.route(
    (url) => /^\/v1\/agents\/[^/]+$/.test(url.pathname),
    (route) => {
      const agent = agentOf(new URL(route.request().url()));
      return route.fulfill(
        agent ? json(agentBody(agent)) : problem(404, "RESOURCE_NOT_FOUND"),
      );
    },
  );
  await page.route(
    (url) => /^\/v1\/agents\/[^/]+\/versions$/.test(url.pathname),
    (route) => {
      const agent = agentOf(new URL(route.request().url()));
      if (!agent) return route.fulfill(problem(404, "RESOURCE_NOT_FOUND"));
      if (route.request().method() === "POST") {
        const input = route.request().postDataJSON() as {
          revision: number;
          config: Record<string, unknown>;
        };
        stub.created.push({
          agentId: agent.id,
          revision: input.revision,
          config: input.config,
          key: route.request().headers()["idempotency-key"],
        });
        const status = failures.create?.[agent.id];
        if (status === 0) return route.abort("failed");
        if (status !== undefined) {
          return route.fulfill(problem(status, "SERVER_ERROR"));
        }
        const pinned = Number(
          Object.values(
            (input.config.skillBindings ?? {}) as Record<string, string>,
          )[0]?.slice(-1) ?? 0,
        );
        const row = {
          id: uuid(7000 + stub.created.length),
          revision: input.revision,
          pinned,
        };
        agent.versions.push(row);
        return route.fulfill(json(versionBody(agent, row), 201));
      }
      return route.fulfill(json({
        items: agent.versions.map((row) => versionBody(agent, row)),
        nextCursor: null,
      }));
    },
  );
  await page.route(
    (url) => /^\/v1\/agents\/[^/]+\/activations$/.test(url.pathname),
    (route) => {
      const agent = agentOf(new URL(route.request().url()));
      if (!agent) return route.fulfill(problem(404, "RESOURCE_NOT_FOUND"));
      const request = route.request().postDataJSON() as { versionId: string };
      stub.activated.push({
        agentId: agent.id,
        versionId: request.versionId,
        ifMatch: route.request().headers()["if-match"] ?? null,
      });
      const status = failures.activate?.[agent.id];
      if (status !== undefined) {
        return route.fulfill(problem(status, "RESOURCE_CONFLICT"));
      }
      agent.activeVersionId = request.versionId;
      agent.version += 1;
      return route.fulfill(json(agentBody(agent)));
    },
  );
  return stub;
}

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: update agents after a publish`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    const open = async (
      page: Page,
      options: {
        role?: "admin" | "developer";
        failures?: Failures;
        withWriter?: boolean;
      } = {},
    ) => {
      await skillsFixture(page, {
        role: options.role ?? "admin",
        usedByItems: options.withWriter
          ? [...USAGE.slice(0, 3), WRITER_USAGE, ...USAGE.slice(3)]
          : USAGE,
      });
      const stub = await stubAgents(
        page,
        options.failures,
        options.withWriter ?? false,
      );
      await page.goto(PAGE);
      const used = page.getByTestId("skill-used-by");
      await expect(used.getByText("Version 4, uses version 1")).toBeVisible();
      return { stub, used };
    };

    test("Update shows only on the agent version in use that is behind", async ({ page }) => {
      const { used } = await open(page);
      await expect(used.getByRole("button", { name: "Update Reviewer" }))
        .toHaveCount(1);
      await expect(used.getByRole("button", { name: "Update Planner" }))
        .toBeVisible();
      await expect(used.getByRole("button", { name: "Update Coder" }))
        .toHaveCount(0);
      await expect(used.getByRole("button", { name: "Update Release" }))
        .toHaveCount(0);
      await expect(
        used.getByRole("button", { name: "Update both to version 3" }),
      )
        .toBeVisible();
      await still(page, `skill-used-by-update-${viewport.name}`);
    });

    if (viewport.name === "desktop") {
      test("a row links its agent and keeps Update on the same line, at the right", async ({ page }) => {
        const { used } = await open(page);
        const row = used.getByRole("listitem").filter({
          hasText: "Version 4, uses version 1",
        });
        const link = row.getByRole("link", { name: "Reviewer" });
        await expect(link).toHaveAttribute(
          "href",
          `/library/agents/${REVIEWER}`,
        );
        const button = row.getByRole("button", { name: "Update Reviewer" });
        const name = (await link.boundingBox())!;
        const action = (await button.boundingBox())!;
        const card = (await used.boundingBox())!;
        expect(Math.abs(
          action.y + action.height / 2 - (name.y + name.height / 2),
        )).toBeLessThan(name.height);
        expect(action.x).toBeGreaterThan(name.x + name.width);
        expect(card.x + card.width - (action.x + action.width))
          .toBeLessThan(48);
      });

      test("no row leaves a version number alone on its own line", async ({ page }) => {
        const { used } = await open(page);
        const lines = await used.getByRole("listitem").evaluateAll((rows) =>
          rows.map((row) => {
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            const byTop = new Map<number, string>();
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const text = node.textContent ?? "";
              for (let at = 0; at < text.length; at += 1) {
                const range = document.createRange();
                range.setStart(node, at);
                range.setEnd(node, at + 1);
                const box = range.getClientRects()[0];
                if (box === undefined || box.width === 0) continue;
                const top = Math.round(box.top);
                byTop.set(top, (byTop.get(top) ?? "") + text[at]);
              }
            }
            return [...byTop.values()].map((line) => line.trim());
          }).flat()
        );
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.filter((line) => /^\d+$/.test(line))).toEqual([]);
      });
    }

    test("each Update sits nearer its own row than the next row", async ({ page }) => {
      const { used } = await open(page);
      const rows = used.getByRole("listitem");
      const count = await rows.count();
      let checked = 0;
      for (let index = 0; index < count - 1; index += 1) {
        const row = rows.nth(index);
        const button = row.getByRole("button", { name: /^Update/ });
        if (await button.count() === 0) continue;
        const text = await row.getByText(/^Version/).first().boundingBox();
        const action = await button.boundingBox();
        const next = await rows.nth(index + 1).boundingBox();
        if (text === null || action === null || next === null) {
          throw new Error("a row has no box");
        }
        const above = action.y - (text.y + text.height);
        const below = next.y - (action.y + action.height);
        expect(below).toBeGreaterThan(above);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(0);
    });

    test("a workflow that is behind says it changes in its own editor", async ({ page }) => {
      const { used } = await open(page);
      await expect(used.getByText(
        "A workflow changes its skill versions in its own editor.",
      )).toBeVisible();
      await expect(used.getByRole("button", { name: "Update Release" }))
        .toHaveCount(0);
    });

    test("a person who cannot administer sees no Update", async ({ page }) => {
      const { used } = await open(page, { role: "developer" });
      await expect(used.getByRole("button", { name: /^Update/ }))
        .toHaveCount(0);
    });

    test("one agent: says what it saves, then saves and uses a new version", async ({ page }) => {
      const { stub, used } = await open(page);
      await used.getByRole("button", { name: "Update Reviewer" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("heading", {
        name: "Use Writing guide version 3 in Reviewer?",
      })).toBeVisible();
      await expect(dialog.getByText(
        "Bakery saves Reviewer as version 5, the same as version 4 but with Writing guide version 3, and puts version 5 in use.",
      )).toBeVisible();
      await expect(dialog.getByText(/Runs already going keep version 4/))
        .toBeVisible();
      await still(page, `skill-used-by-update-dialog-${viewport.name}`);
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(used.getByText("Updated 1 agent.")).toBeVisible();
      expect(stub.created).toHaveLength(1);
      expect(stub.created[0]).toMatchObject({
        agentId: REVIEWER,
        revision: 5,
        config: {
          harness: "claude_code",
          skillBindings: { "writing-guide": versionId(IDS.writingGuide, 3) },
        },
      });
      expect(stub.created[0]?.key).toBeTruthy();
      expect(stub.activated).toEqual([
        { agentId: REVIEWER, versionId: uuid(7001), ifMatch: '"v1"' },
      ]);
      await expect(used.getByRole("button", { name: "Update Reviewer" }))
        .toHaveCount(0);
    });

    test("Update all updates every agent that is behind", async ({ page }) => {
      const { stub, used } = await open(page);
      await used.getByRole("button", { name: "Update both to version 3" })
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("heading", {
        name: "Update 2 agents to Writing guide version 3?",
      })).toBeVisible();
      await expect(dialog.getByText(/Reviewer and Planner/)).toBeVisible();
      await still(page, `skill-used-by-update-all-dialog-${viewport.name}`);
      await dialog.getByRole("button", { name: "Update 2 agents" }).click();
      await expect(used.getByText("Updated 2 agents.")).toBeVisible();
      await still(page, `skill-used-by-updated-${viewport.name}`);
      expect(stub.created.map((entry) => entry.agentId)).toEqual([
        REVIEWER,
        PLANNER,
      ]);
      expect(stub.activated.map((entry) => entry.agentId)).toEqual([
        REVIEWER,
        PLANNER,
      ]);
      await expect(used.getByRole("button", { name: /^Update/ }))
        .toHaveCount(0);
    });

    test("an agent changed somewhere else is named and left alone", async ({ page }) => {
      const { stub, used } = await open(page, {
        failures: { activate: { [PLANNER]: 412 } },
      });
      await used.getByRole("button", { name: "Update both to version 3" })
        .click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Update 2 agents",
      }).click();
      const notice = used.getByRole("status");
      await expect(notice).toContainText("Updated 1 of 2.");
      await expect(notice).toContainText(
        "Changed somewhere else, so it was not updated.",
      );
      await expect(notice.getByRole("link", { name: "Planner" }))
        .toHaveAttribute("href", `/library/agents/${PLANNER}`);
      expect(stub.created).toHaveLength(2);
      await still(page, `skill-used-by-update-partial-${viewport.name}`);
    });

    test("an agent whose version in use moved before the save is not touched", async ({ page }) => {
      const { stub, used } = await open(page);
      await used.getByRole("button", { name: "Update Reviewer" }).click();
      stub.moved.add(REVIEWER);
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Save and use",
      }).click();
      await expect(used.getByRole("status")).toContainText("Updated 0 of 1.");
      await expect(used.getByRole("status")).toContainText(
        "Changed somewhere else, so it was not updated.",
      );
      expect(stub.created).toEqual([]);
    });

    test("one agent updated and one that failed are both said", async ({ page }) => {
      const { stub, used } = await open(page, {
        failures: { create: { [REVIEWER]: 500 } },
      });
      await used.getByRole("button", { name: "Update both to version 3" })
        .click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Update 2 agents",
      }).click();
      const notice = used.getByRole("status");
      await expect(notice).toContainText("Updated 1 of 2.");
      await expect(notice.getByRole("link", { name: "Reviewer" }))
        .toHaveAttribute("href", `/library/agents/${REVIEWER}`);
      await expect(notice).toContainText("Could not be updated. Try again.");
      expect(stub.activated.map((row) => row.agentId)).toEqual([PLANNER]);
      await still(page, `skill-used-by-update-mixed-${viewport.name}`);
    });

    test("a lost connection lists the agent that hit it and every one after it", async ({ page }) => {
      const { stub, used } = await open(page, {
        failures: { create: { [PLANNER]: 0 } },
        withWriter: true,
      });
      await used.getByRole("button", { name: "Update all 3 to version 3" })
        .click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: /^Update 3 agents/,
      }).click();
      const notice = used.getByRole("status");
      await expect(notice).toContainText("Updated 1 of 3.");
      await expect(notice.getByRole("link", { name: "Planner" }))
        .toHaveAttribute("href", `/library/agents/${PLANNER}`);
      await expect(notice.getByRole("link", { name: "Writer" }))
        .toHaveAttribute("href", `/library/agents/${WRITER}`);
      await expect(
        notice.getByText("Not updated: the connection was lost. Try again."),
      ).toHaveCount(2);
      expect(stub.activated.map((row) => row.agentId)).toEqual([REVIEWER]);
      await still(page, `skill-used-by-update-lost-${viewport.name}`);
    });

    test("a failed save keeps the dialog open and says so", async ({ page }) => {
      const { stub, used } = await open(page, {
        failures: { create: { [REVIEWER]: 500 } },
      });
      await used.getByRole("button", { name: "Update Reviewer" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await still(page, `skill-used-by-update-failed-${viewport.name}`);
      expect(stub.activated).toEqual([]);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
    });
  });
}
