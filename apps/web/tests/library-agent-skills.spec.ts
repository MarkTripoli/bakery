import { expect, type Page, test } from "@playwright/test";
import {
  type AgentVersionRow,
  definition,
  libraryFixture,
  type Options,
  uuid,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const AT = "2026-03-01T10:00:00.000Z";
const AGENT = definition(20, "Reviewer", {
  description: "Reviews the change for a task.",
  activeVersionId: uuid(2002),
});
const skillVersionId = (skill: number, revision: number) =>
  uuid(7000 + skill * 10 + revision);
const HOUSE = 1;
const NOTES = 2;
const OLD = 3;
const CHANGELOG = 4;
const COMMIT = 5;
const SECURITY = 6;

const skill = (
  index: number,
  slug: string,
  name: string,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(6000 + index),
  sourceId: null,
  slug,
  name,
  description: null,
  activeVersionId: skillVersionId(index, 1),
  activeRevision: 1,
  enabled: true,
  scope: "organization",
  ownerPrincipalId: null,
  createdAt: AT,
  updatedAt: AT,
  version: 1,
  copiedFromSkillId: null,
  copiedFromVersionId: null,
  ...over,
});
const SKILLS = [
  skill(HOUSE, "house-style", "House style", {
    activeVersionId: skillVersionId(HOUSE, 4),
    activeRevision: 4,
  }),
  skill(NOTES, "release-notes", "Release notes", {
    scope: "global",
    activeVersionId: skillVersionId(NOTES, 2),
    activeRevision: 2,
  }),
  skill(OLD, "old-checklist", "Old checklist", { enabled: false }),
  skill(CHANGELOG, "changelog-writer", "Changelog writer", {
    activeVersionId: skillVersionId(CHANGELOG, 2),
    activeRevision: 2,
  }),
  skill(COMMIT, "commit-messages", "Commit messages", {
    scope: "global",
    activeVersionId: skillVersionId(COMMIT, 5),
    activeRevision: 5,
  }),
  skill(SECURITY, "security-review", "Security review"),
];
const skillVersion = (index: number, revision: number) => ({
  id: skillVersionId(index, revision),
  skillId: uuid(6000 + index),
  revision,
  sourceRevision: "a1b2c3d",
  digest: String(revision).repeat(64),
  entryPath: "SKILL.md",
  manifest: { schemaVersion: 1, entryPath: "SKILL.md", files: [] },
  status: "published",
  createdBy: uuid(1),
  createdAt: AT,
  updatedAt: AT,
  version: 1,
  publishedAt: `2026-03-0${revision}T10:00:00.000Z`,
  label: null,
});
const SKILL_VERSIONS = [
  skillVersion(HOUSE, 1),
  skillVersion(HOUSE, 2),
  skillVersion(HOUSE, 3),
  skillVersion(HOUSE, 4),
  skillVersion(NOTES, 2),
  skillVersion(OLD, 1),
  skillVersion(CHANGELOG, 2),
  skillVersion(COMMIT, 5),
  skillVersion(SECURITY, 1),
];

const agentVersion = (
  n: number,
  revision: number,
  config: Record<string, unknown>,
): AgentVersionRow => ({
  id: uuid(2000 + n),
  agentId: AGENT.id,
  revision,
  config,
});
const BASE_CONFIG = {
  harness: "claude_code",
  billing: {
    provider: "anthropic",
    billingAccountId: "acct-1",
    model: "claude-opus-5-5",
    billingRoute: "api",
    maxTokens: 8000,
    maxUsdReservation: 2,
    pricingMetadataSnapshot: "snapshot-1",
  },
  allowedCapabilities: ["repo.read"],
  promptBindings: { system: "p-1" },
};
const BINDINGS = {
  "house-style": skillVersionId(HOUSE, 3),
  "release-notes": skillVersionId(NOTES, 2),
  "old-checklist": skillVersionId(OLD, 1),
};
const versions = (bindings: Record<string, string> = BINDINGS) => [
  agentVersion(1, 1, { harness: "codex" }),
  agentVersion(2, 2, { ...BASE_CONFIG, skillBindings: bindings }),
];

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
    retryable: false,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});

type Created = {
  revision: number;
  config: Record<string, unknown>;
  digest: string;
  key: string | undefined;
};

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: agent skills`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    const open = async (
      page: Page,
      over: Partial<Options> & { create?: "conflict" } = {},
      agentVersions: AgentVersionRow[] = versions(),
    ) => {
      const { create, ...rest } = over;
      const options: Options = {
        agents: [{ ...AGENT }],
        agentVersions,
        ...rest,
      };
      const seen = await libraryFixture(page, options);
      const created: Created[] = [];
      await page.route(
        (url) => /^\/v1\/skills\/[^/]+$/.test(url.pathname),
        (route) => {
          const id = new URL(route.request().url()).pathname.split("/")[3];
          const found = SKILLS.find((item) => item.id === id);
          return route.fulfill(
            found ? json(found) : problem(404, "RESOURCE_NOT_FOUND"),
          );
        },
      );
      await page.route(
        (url) => /^\/v1\/skill-versions\/[^/]+$/.test(url.pathname),
        (route) => {
          const id = new URL(route.request().url()).pathname.split("/")[3];
          const found = SKILL_VERSIONS.find((item) => item.id === id);
          return route.fulfill(
            found ? json(found) : problem(404, "RESOURCE_NOT_FOUND"),
          );
        },
      );
      await page.route(
        (url) => /^\/v1\/skills\/[^/]+\/versions$/.test(url.pathname),
        (route) => {
          const id = new URL(route.request().url()).pathname.split("/")[3];
          return route.fulfill(json({
            items: SKILL_VERSIONS.filter((item) => item.skillId === id),
            nextCursor: null,
          }));
        },
      );
      await page.route(
        (url) => url.pathname === "/v1/skills",
        (route) => {
          const q = new URL(route.request().url()).searchParams.get("q");
          return route.fulfill(json({
            items: SKILLS.filter((item) =>
              q === null || item.name.toLowerCase().includes(q.toLowerCase())
            ),
            nextCursor: null,
          }));
        },
      );
      await page.route(
        (url) => /^\/v1\/agents\/[^/]+\/versions$/.test(url.pathname),
        (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          if (create === "conflict") {
            return route.fulfill(problem(409, "STATE_CONFLICT"));
          }
          const input = route.request().postDataJSON() as Omit<Created, "key">;
          created.push({
            ...input,
            key: route.request().headers()["idempotency-key"],
          });
          const row: AgentVersionRow = {
            id: uuid(2100 + input.revision),
            agentId: AGENT.id,
            revision: input.revision,
            config: input.config,
          };
          agentVersions.push(row);
          return route.fulfill(json({
            id: row.id,
            agentId: row.agentId,
            revision: row.revision,
            config: row.config,
            digest: input.digest,
            createdBy: uuid(1),
            createdAt: AT,
            updatedAt: AT,
            version: 1,
          }, 201));
        },
      );
      await page.goto(`/library/agents/${AGENT.id}`);
      await expect(page.getByTestId("agent-skills")).toBeVisible();
      return { seen, created, options };
    };
    const section = (page: Page) => page.getByTestId("agent-skills");
    const row = (page: Page, binding: string) =>
      section(page).locator(`[data-skill-binding="${binding}"]`);
    const removable = (page: Page, binding: string) =>
      viewport.width < 600
        ? row(page, binding).getByRole("button", { name: /^More for/ })
        : row(page, binding).getByRole("button", {
          name: "Remove",
          exact: true,
        });
    const menu = (page: Page, name: string) =>
      section(page).getByRole("button", { name: `More for ${name}` });

    test("each skill shows who it belongs to, the version used, and the one thing to do", async ({ page }) => {
      await open(page);
      await expect(row(page, "house-style")).toContainText("House style");
      await expect(row(page, "house-style")).toContainText("Organization");
      await expect(row(page, "house-style")).toContainText("Version 3");
      await expect(row(page, "house-style")).toContainText(
        "Version 4 is the one given out now.",
      );
      await expect(
        row(page, "house-style").getByRole("button", { name: "Use version 4" }),
      ).toBeVisible();
      await expect(row(page, "release-notes")).toContainText(
        "Shared by Bakery",
      );
      await expect(row(page, "release-notes")).toContainText("Version 2");
      await expect(
        row(page, "release-notes").getByRole("button", {
          name: /Use version|^Remove$/,
        }),
      ).toHaveCount(0);
      await expect(row(page, "old-checklist")).toContainText("Turned off");
      await expect(row(page, "old-checklist")).toContainText(
        "Reviewer runs are refused while it is turned off.",
      );
      await expect(
        removable(page, "old-checklist"),
      ).toBeVisible();
      await expect(
        row(page, "house-style").getByRole("link", { name: "House style" }),
      ).toHaveAttribute("href", `/library/skills/${uuid(6000 + HOUSE)}`);
      await still(page, "agent-skills");
      if (viewport.width < 600) {
        const spacing = await row(page, "house-style").evaluate((element) => {
          const caption = [...element.querySelectorAll("p, span")].find((
            node,
          ) => node.textContent === "Version 4 is the one given out now.")
            ?.getBoundingClientRect();
          const main = [...element.querySelectorAll("button")].find((button) =>
            button.textContent === "Use version 4"
          )?.getBoundingClientRect();
          const more = [...element.querySelectorAll("button")].find((button) =>
            button.getAttribute("aria-haspopup") !== null
          )?.getBoundingClientRect();
          return {
            captionGap: (main?.top ?? 0) - (caption?.bottom ?? 0),
            moreBeforeMain: (more?.top ?? 1e9) < (main?.top ?? 0),
          };
        });
        expect(spacing.captionGap).toBeGreaterThanOrEqual(4);
        expect(spacing.moreBeforeMain).toBe(true);
      }
    });

    test("Use version 4 saves the next agent version with that one skill changed and puts it in use", async ({ page }) => {
      const { seen, created } = await open(page);
      await row(page, "house-style").getByRole("button", {
        name: "Use version 4",
      }).click();
      const dialog = page.getByRole("alertdialog", {
        name: "Use House style version 4 in Reviewer?",
      });
      await expect(dialog).toContainText(
        "Bakery saves Reviewer as version 3, the same as version 2 but with House style version 4, and puts version 3 in use.",
      );
      await expect(dialog).toContainText(
        "Runs already going keep version 2. To go back, choose Use this version on version 2 under Versions.",
      );
      await still(page, "agent-skills-use-version");
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(dialog).toHaveCount(0);
      expect(created).toHaveLength(1);
      expect(created[0]?.revision).toBe(3);
      expect(created[0]?.config).toEqual({
        ...BASE_CONFIG,
        skillBindings: {
          ...BINDINGS,
          "house-style": skillVersionId(HOUSE, 4),
        },
      });
      expect(created[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(created[0]?.key).toBeTruthy();
      expect(seen.agentActivations).toHaveLength(1);
      expect(seen.agentActivations[0]?.body).toEqual({
        versionId: uuid(2103),
      });
      await expect(
        row(page, "house-style").getByRole("button", { name: "Use version 4" }),
      ).toHaveCount(0);
      await expect(row(page, "house-style")).toContainText("Version 4");
    });

    test("Choose another version lists the published versions, newest first, and saves the one picked", async ({ page }) => {
      const { created } = await open(page);
      await menu(page, "House style").click();
      await page.getByRole("button", { name: "Choose another version" })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Choose a version of House style for Reviewer",
      });
      const options = dialog.getByRole("radio");
      await expect(options).toHaveCount(4);
      await expect(options.first()).toHaveAccessibleName(/Version 4/);
      await expect(dialog).toContainText("Used now");
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(dialog.getByText("Choose a version to use.")).toBeVisible();
      await dialog.getByRole("radio", { name: /Version 1 · Published/ })
        .check();
      await still(page, "agent-skills-choose-version");
      await dialog.getByRole("button", { name: "Save and use" }).click();
      await expect(dialog).toHaveCount(0);
      expect(created[0]?.config).toEqual({
        ...BASE_CONFIG,
        skillBindings: {
          ...BINDINGS,
          "house-style": skillVersionId(HOUSE, 1),
        },
      });
    });

    test("Remove saves a version without the skill", async ({ page }) => {
      const { created } = await open(page);
      await menu(page, "Release notes").click();
      await page.getByRole("button", { name: "Remove from Reviewer" })
        .click();
      const dialog = page.getByRole("alertdialog", {
        name: "Remove Release notes from Reviewer?",
      });
      await expect(dialog).toContainText(
        "Bakery saves Reviewer as version 3 without Release notes and puts it in use.",
      );
      await dialog.getByRole("button", { name: "Remove", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
      const { "release-notes": _gone, ...kept } = BINDINGS;
      expect(created[0]?.config).toEqual({
        ...BASE_CONFIG,
        skillBindings: kept,
      });
      await expect(row(page, "release-notes")).toHaveCount(0);
    });

    test("Add a skill offers the ones not used, finds by name, and asks for a choice", async ({ page }) => {
      const { created } = await open(page);
      await section(page).getByRole("button", { name: "Add a skill" }).click();
      const dialog = page.getByRole("dialog", {
        name: "Add a skill to Reviewer",
      });
      const options = dialog.getByRole("radio");
      await expect(options).toHaveCount(3);
      await expect(dialog).toContainText("Organization · Version 2");
      await expect(dialog).toContainText("Shared by Bakery · Version 5");
      await expect(dialog).toContainText(
        "Skills Reviewer already uses are not listed.",
      );
      await expect(dialog).toContainText(
        "Bakery saves Reviewer as version 3 with the skill added and puts it in use. Runs already going keep version 2.",
      );
      await dialog.getByRole("button", { name: "Add skill" }).click();
      await expect(dialog.getByText("Choose a skill to add.")).toBeVisible();
      await dialog.getByRole("searchbox", { name: "Find a skill" }).fill(
        "commit",
      );
      await expect(options).toHaveCount(1);
      await dialog.getByRole("radio", { name: /Commit messages/ }).check();
      await still(page, "agent-skills-add");
      await dialog.getByRole("button", { name: "Add skill" }).click();
      await expect(dialog).toHaveCount(0);
      expect(created[0]?.config).toEqual({
        ...BASE_CONFIG,
        skillBindings: {
          ...BINDINGS,
          "commit-messages": skillVersionId(COMMIT, 5),
        },
      });
      await expect(row(page, "commit-messages")).toContainText(
        "Commit messages",
      );
    });

    test("someone else saving first shows the notice and saves nothing", async ({ page }) => {
      const { seen, created } = await open(page, { create: "conflict" });
      await row(page, "house-style").getByRole("button", {
        name: "Use version 4",
      }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Save and use",
      }).click();
      await expect(
        section(page).getByText(
          "Someone else changed Reviewer. The latest is shown.",
        ),
      ).toBeVisible();
      expect(created).toHaveLength(0);
      expect(seen.agentActivations).toHaveLength(0);
      await still(page, "agent-skills-conflict");
    });

    test("a version saved but not put in use says so and Use this version finishes it", async ({ page }) => {
      const { seen, options } = await open(page, { conflict: "activate" });
      await row(page, "house-style").getByRole("button", {
        name: "Use version 4",
      }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Save and use",
      }).click();
      const notice = section(page).getByText(
        "Saved as version 3, but it is not in use yet.",
      );
      await expect(notice).toBeVisible();
      await still(page, "agent-skills-not-in-use");
      options.conflict = undefined;
      await section(page).getByRole("button", { name: "Use this version" })
        .click();
      await expect(notice).toHaveCount(0);
      expect(seen.agentActivations.at(-1)?.body).toEqual({
        versionId: uuid(2103),
      });
    });

    test("a skill that cannot be read is named plainly and can be removed", async ({ page }) => {
      await open(
        page,
        {},
        versions({ ...BINDINGS, secret: skillVersionId(9, 1) }),
      );
      await expect(row(page, "secret")).toContainText(
        "This skill can't be shown to you.",
      );
      await expect(row(page, "secret").getByRole("link")).toHaveCount(0);
      await expect(
        removable(page, "secret"),
      ).toBeVisible();
    });

    test("an agent with no skills says so", async ({ page }) => {
      await open(page, {}, versions({}));
      await expect(section(page)).toContainText("Reviewer uses no skills.");
      await still(page, "agent-skills-none");
    });

    test("with no version in use a change builds on the newest and the dialog says so", async ({ page }) => {
      await open(
        page,
        { agents: [{ ...AGENT, activeVersionId: null }] },
      );
      await section(page).getByRole("button", { name: "Add a skill" }).click();
      await expect(page.getByRole("dialog")).toContainText(
        "Reviewer has no version in use, so this builds on version 2, the newest.",
      );
    });

    test("a member reads the skills and gets no controls", async ({ page }) => {
      await open(page, { role: "developer" });
      await expect(section(page)).toContainText(
        "Only administrators can change an agent's skills.",
      );
      await expect(
        section(page).getByRole("button", {
          name: /Add a skill|Use version|Remove|More for/,
        }),
      ).toHaveCount(0);
    });
  });
}
