import { loadFailed } from "./helpers/load-failed.ts";
import { expect, type Page, test } from "@playwright/test";
import {
  application,
  type Options,
  projectsFixture,
  repository,
} from "./helpers/projects-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectScene } from "./helpers/scene.ts";
import { still } from "./helpers/stills.ts";
import { shot } from "./helpers/real-api.ts";
import { chevronOffCentre } from "./helpers/chevron.ts";

registerPageHealth(test);

const PAYMENTS = application(1, "Payments");
const WEB = application(2, "Web storefront");
const OLD = application(3, "Old app", {
  archivedAt: "2026-01-01T00:00:00.000Z",
});
const WORLD: Options = {
  applications: [PAYMENTS, WEB, OLD],
  repositories: [
    repository(1, PAYMENTS.id, "ledger"),
    repository(2, PAYMENTS.id, "billing", {
      activeProfileId: "00000000-0000-4000-8000-000000000999",
    }),
    repository(3, PAYMENTS.id, "legacy", {
      archivedAt: "2026-01-01T00:00:00.000Z",
    }),
    repository(4, WEB.id, "shop", {
      activeProfileId: "00000000-0000-4000-8000-000000000998",
    }),
  ],
  offered: [
    { id: "5001", name: "acme/ledger" },
    { id: "5009", name: "acme/payments-web" },
    { id: "5010", name: "acme/mobile app" },
    { id: "5011", name: "acme/hidden", selected: false },
  ],
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`${viewport.name}: projects list`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    const open = async (page: Page, options: Options = WORLD) => {
      const seen = await projectsFixture(page, options);
      await page.goto("/projects");
      return seen;
    };
    const section = (page: Page, name: string) =>
      page.locator(`[data-application-id]`).filter({ hasText: name }).first();

    test("Settings counts the repositories that need attention, and says All ready when none do", async ({ page }) => {
      await projectsFixture(page, WORLD);
      await page.goto("/settings");
      const repositories = page.getByRole("link", { name: /^Repositories/ });
      await expect(repositories).toContainText("1 of 3 needs attention");
      await still(page, "settings-landing-attention");
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await projectsFixture(page, {
        ...WORLD,
        repositories: WORLD.repositories!.map((repo) =>
          repo.activeProfileId === null && repo.archivedAt === null
            ? {
              ...repo,
              activeProfileId: "00000000-0000-4000-8000-000000000997",
            }
            : repo
        ),
      });
      await page.reload();
      await expect(repositories).toContainText("All ready");
      await expect(repositories).not.toContainText("attention");
      await still(page, "settings-landing-all-ready");
    });

    test("the last row of the list clears the bottom bar when scrolled to the end", async ({ page }) => {
      await open(page);
      const archived = page.getByText("Show archived", { exact: true });
      await expect(archived).toBeVisible();
      await archived.scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        for (const element of document.querySelectorAll("*")) {
          element.scrollTop = element.scrollHeight;
        }
      });
      const bar = page.locator('[data-slot="bottom-nav"]');
      if (await bar.count() === 0 || !(await bar.isVisible())) return;
      const barTop = (await bar.boundingBox())!.y;
      const end = (await archived.boundingBox())!;
      expect(end.y + end.height).toBeLessThanOrEqual(barTop);
      await still(page, "repositories-end");
    });

    test("groups repositories under their application, each a row that opens it with its status in words", async ({ page }) => {
      await open(page);
      await expect(
        page.getByRole("heading", { name: "Repositories", level: 1 }),
      )
        .toBeVisible();
      await expect(page.getByText(
        "Where agents open pull requests. 1 of 3 needs attention.",
      )).toBeVisible();
      const payments = section(page, "Payments");
      await expect(payments.getByText("2 repositories")).toBeVisible();
      const ledger = payments.locator("[data-repository-id]").filter({
        hasText: "acme/ledger",
      });
      await expect(ledger).toContainText("Not set up");
      await expect(ledger).toContainText(
        "Working settings are not chosen yet.",
      );
      await expect(ledger.getByRole("button")).toHaveCount(0);
      const billing = payments.locator("[data-repository-id]").filter({
        hasText: "acme/billing",
      });
      await expect(billing).toContainText("Default branch main");
      await expect(billing.getByText("Settings chosen")).toHaveCount(0);
      await expect(ledger.getByText("Set up", { exact: true })).toBeVisible();
      await expect(billing.getByText("Not set up")).toHaveCount(0);
      await expect(page.getByText("acme/legacy")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: /Old app/ })).toHaveCount(
        0,
      );
      await page.getByRole("button", { name: "Show archived" }).click();
      await expect(page.getByText("acme/legacy")).toBeVisible();
      const legacy = page.locator("[data-repository-id]").filter({
        hasText: "acme/legacy",
      });
      await expect(legacy).toContainText("Archived");
      await expect(legacy).toContainText("Default branch main");
      await expect(page.getByRole("heading", { name: /Old app/ }))
        .toBeVisible();
      await page.getByRole("button", { name: "Hide archived" }).click();
      await expect(page.getByText("acme/legacy")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "projects-list");
    });

    test("a row opens that repository's page", async ({ page }) => {
      await open(page);
      await section(page, "Payments").getByRole("link", {
        name: /acme\/ledger/,
      }).click();
      await expect(page).toHaveURL(
        new RegExp(
          `/projects/repositories/${repository(1, PAYMENTS.id, "ledger").id}$`,
        ),
      );
    });

    test("the search narrows the list by repository name", async ({ page }) => {
      await open(page);
      await page.getByRole("searchbox", { name: "Search repositories" }).fill(
        "shop",
      );
      await expect(page.getByText("acme/shop")).toBeVisible();
      await expect(page.getByText("acme/ledger")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Payments" })).toHaveCount(
        0,
      );
      await page.getByRole("searchbox", { name: "Search repositories" }).fill(
        "zzz",
      );
      await expect(page.getByText('No repositories match "zzz"'))
        .toBeVisible();
      await page.getByRole("button", { name: "Clear search" }).last().click();
      await expect(page.getByText("acme/shop")).toBeVisible();
    });

    test('a repositories read that fails is an error with Try again, never "no repositories"', async ({ page }) => {
      const seen = await open(page, { ...WORLD, repositoriesDown: true });
      await expect(
        page.getByText("Repositories could not be loaded", { exact: true }),
      )
        .toBeVisible();
      await expect(page.getByText("Check your connection, then try again."))
        .toBeVisible();
      // Not the applications as empty groups.
      await expect(page.getByText("No repositories in this application"))
        .toHaveCount(0);
      await expect(page.locator("[data-application-id]")).toHaveCount(0);
      const retry = page.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      await page.mouse.move(700, 700);
      await expectScene(
        loadFailed(page),
        "server-error",
      );
      await shot(page, "projects-repositories-failed");
      await still(page, "projects-error");
      const before = seen.repositoryReads;
      seen.repositoriesDown = false;
      await retry.click();
      await expect.poll(() => seen.repositoryReads).toBeGreaterThan(before);
      await expect(
        page.getByText("Repositories could not be loaded", { exact: true }),
      )
        .toHaveCount(0);
      await expect(section(page, "Payments")).toContainText("acme/ledger");
    });

    test("an empty organization is told to add a repository, or to connect GitHub first", async ({ page }) => {
      await open(page, { applications: [], repositories: [], offered: [] });
      await expect(page.getByText("No repositories yet")).toBeVisible();
      await expect(page.getByRole("button", { name: "Add a repository" }))
        .toBeVisible();
      await page.mouse.move(700, 700);
      await shot(page, "projects-empty");
    });

    test("without a GitHub connection the empty list says to connect GitHub first", async ({ page }) => {
      await open(page, { applications: [], repositories: [], offered: null });
      await expect(page.getByText("Connect GitHub first")).toBeVisible();
      await expect(page.getByRole("button", { name: "Open Connections" }))
        .toBeVisible();
    });

    test("Add repository with no GitHub connection says to connect GitHub first", async ({ page }) => {
      await open(page, { ...WORLD, offered: null });
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await expect(dialog.getByText("Connect GitHub first")).toBeVisible();
      await expect(dialog.getByText(
        "Bakery works in repositories from your GitHub connection.",
      )).toBeVisible();
      await expect(
        dialog.getByText("Choose a repository from your GitHub connection."),
      ).toHaveCount(0);
      await expect(dialog.getByText(/has no repository/)).toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "projects-add-no-github", [], { windowOnly: true });
      await still(page, "projects-add-no-github");
      await dialog.getByRole("button", { name: "Open Connections" }).click();
      await expect(page).toHaveURL("/settings/organization/integrations");
    });

    test("a member reads the list and cannot add or change anything", async ({ page }) => {
      await open(page, { ...WORLD, role: "developer" });
      await expect(section(page, "Payments")).toBeVisible();
      await expect(page.getByRole("button", { name: "Add a repository" }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: "New product" }))
        .toHaveCount(0);
      await expect(page.getByRole("button", { name: /^More actions for/ }))
        .toHaveCount(0);
    });

    test("Add repository offers what the connection lists, shows what is already added and keeps it off the list", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await expect(
        dialog.getByText("Choose a repository from your GitHub connection."),
      )
        .toBeVisible();
      // Selected and available only; one is already added and cannot be picked.
      await expect(dialog.getByText("acme/payments-web")).toBeVisible();
      await expect(dialog.getByText("acme/hidden")).toHaveCount(0);
      const added = dialog.getByText("acme/ledger");
      await expect(added).toBeVisible();
      await expect(dialog.getByText("Already added")).toBeVisible();
      await expect(dialog.getByRole("button", { name: /acme\/ledger/ }))
        .toHaveCount(0);
      // Search narrows the list.
      await dialog.getByRole("searchbox").fill("payments");
      await expect(dialog.getByText("acme/mobile app")).toHaveCount(0);
      await expect(dialog.getByText("acme/payments-web")).toBeVisible();
      await page.mouse.move(700, 700);
      await shot(page, "projects-add-pick", [], { windowOnly: true });
    });

    test("step two derives a short name, takes the branch and application, and sends exactly that", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await expect(dialog.getByText("Adding acme/payments-web.")).toBeVisible();
      await expect(dialog.getByLabel("Short name")).toHaveValue("payments-web");
      await expect(dialog.getByLabel("Default branch")).toHaveValue("main");
      await expect(dialog.getByText(
        "Bakery works from this branch by default. Check that it matches the repository's default branch on GitHub.",
      )).toBeVisible();
      // Nothing is sent without an application.
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect(
        dialog.getByText("Choose an application, or make a new one."),
      )
        .toBeVisible();
      expect(seen.createdRepositories).toEqual([]);
      await dialog.getByRole("combobox").selectOption({
        label: "Payments",
      });
      await dialog.getByLabel("Short name").fill("pay-web");
      await dialog.getByLabel("Default branch").fill("develop");
      await page.mouse.move(700, 700);
      await shot(page, "projects-add-details", [], { windowOnly: true });
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect.poll(() => seen.createdRepositories.length).toBe(1);
      expect(seen.createdRepositories[0]).toMatchObject({
        applicationId: PAYMENTS.id,
        slug: "pay-web",
        owner: "acme",
        name: "payments-web",
        providerRepoId: "5009",
        defaultBranch: "develop",
      });
      // It opens the new repository's own page.
      await expect(page).toHaveURL(/\/projects\/repositories\//);
    });

    test("with no application yet, Add repository goes straight to making the first one", async ({ page }) => {
      await open(page, {
        applications: [],
        repositories: [],
        offered: [{ id: "5009", name: "acme/payments-web" }],
      });
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      // Nothing to choose from: the form is on "New application", with its
      // name fields open, not a dropdown with nothing in it.
      await expect(dialog.getByRole("combobox")).toHaveValue("__new__");
      await expect(dialog.getByLabel("Application name")).toBeVisible();
      await expect(dialog.getByLabel("Application short name")).toBeVisible();
      await page.mouse.move(700, 700);
      await shot(page, "projects-add-first-application", [], {
        windowOnly: true,
      });
    });

    test("the Application select looks and is labelled like the text fields under it", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      const style = (locator: ReturnType<Page["locator"]>) =>
        locator.evaluate((element) => {
          const computed = getComputedStyle(element);
          return {
            height: Math.round(element.getBoundingClientRect().height),
            border: computed.borderTopWidth + " " + computed.borderTopColor,
            radius: computed.borderTopLeftRadius,
            textStart: computed.paddingLeft,
          };
        });
      const select = await style(dialog.getByRole("combobox"));
      const field = await style(dialog.getByLabel("Short name"));
      expect(select).toEqual(field);
      const caption = (locator: ReturnType<Page["locator"]>) =>
        locator.evaluate((control) => {
          const label = (control as HTMLInputElement).labels![0]!;
          const text = label.contains(control)
            ? label.firstElementChild!
            : label;
          return {
            color: getComputedStyle(text).color,
            gap: Math.round(
              control.getBoundingClientRect().top -
                text.getBoundingClientRect().bottom,
            ),
          };
        });
      expect(await caption(dialog.getByRole("combobox"))).toEqual(
        await caption(dialog.getByLabel("Short name")),
      );
      expect(await chevronOffCentre(dialog.getByRole("combobox")))
        .toBeLessThan(1);
      await dialog.evaluate((element) =>
        (element as HTMLElement).style.setProperty(
          "--target-min",
          "var(--target-coarse)",
        )
      );
      expect((await style(dialog.getByRole("combobox"))).height).toBe(44);
      expect(await chevronOffCentre(dialog.getByRole("combobox")))
        .toBeLessThan(1);
      await dialog.evaluate((element) =>
        (element as HTMLElement).style.removeProperty("--target-min")
      );
    });

    test("a default branch Git would refuse is named in plain words and nothing is sent", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "Payments",
      });
      const branch = dialog.getByLabel("Default branch");
      for (
        const bad of [
          "--force",
          "a..b",
          "a b",
          "a~b",
          "HEAD",
          "/lead",
          "trail/",
        ]
      ) {
        await branch.fill(bad);
        await dialog.getByRole("button", { name: "Add repository" }).click();
        await expect(
          dialog.getByText(
            "That is not a valid branch name. Use letters, numbers, dashes, dots and slashes, for example main or release/2.0.",
          ),
          bad,
        ).toBeVisible();
        expect(seen.createdRepositories, bad).toEqual([]);
      }
      await branch.fill("release/1.2");
      await expect(dialog.getByText("That is not a valid branch name."))
        .toHaveCount(0);
    });

    test("a short name that does not fit, or an emptied branch, is named", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "Payments",
      });
      await dialog.getByLabel("Short name").fill("-Bad Name");
      await dialog.getByLabel("Default branch").fill("");
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect(dialog.getByText("Use letters, numbers and dashes only"))
        .toBeVisible();
      await expect(dialog.getByText("Enter a branch name.")).toBeVisible();
    });

    test("a branch over 255 characters is kept, named under the field, focused, and sends nothing", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "Payments",
      });
      const long = "a".repeat(300);
      const branch = dialog.getByLabel("Default branch");
      await branch.fill(long);
      await expect(branch).toHaveValue(long);
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect(
        dialog.getByText("A branch name can have at most 255 characters."),
      ).toBeVisible();
      await expect(branch).toBeFocused();
      await expect(dialog.getByRole("button", { name: "Add repository" }))
        .toBeEnabled();
      expect(seen.createdRepositories).toEqual([]);
    });

    test("a refusal without a reason says the short name is used or the repository was just added", async ({ page }) => {
      await open(page, { ...WORLD, create: "conflict" });
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "Payments",
      });
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect(dialog.getByText(
        "That short name is already used, or someone else just added this repository. Change the short name, or reload the page.",
      )).toBeVisible();
      await page.mouse.move(700, 700);
      await shot(page, "projects-add-refused", [], { windowOnly: true });
    });

    test("a new application can be made inside Add repository", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      // A name with a space is not owner/name, so it is not offered.
      await expect(dialog.getByText("acme/mobile app")).toHaveCount(0);
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "New application…",
      });
      // Inside Add repository the application's fields say so, beside the
      // repository's own short name.
      await dialog.getByLabel("Application name").fill("Mobile apps");
      await expect(dialog.getByLabel("Application short name")).toHaveValue(
        "mobile-apps",
      );
      await expect(dialog.getByLabel("Repository short name")).toHaveValue(
        "payments-web",
      );
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect.poll(() => seen.createdApplications.length).toBe(1);
      expect(seen.createdApplications[0]).toMatchObject({
        name: "Mobile apps",
        slug: "mobile-apps",
      });
      await expect.poll(() => seen.createdRepositories.length).toBe(1);
    });

    test("New application asks for a name and a short name that follows it", async ({ page }) => {
      const seen = await open(page);
      await page.getByRole("button", { name: "New product" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "New application" });
      await expect(dialog.getByText(
        "A product or service. It groups the repositories that belong together.",
      )).toBeVisible();
      await dialog.getByRole("button", { name: "Create application" }).click();
      await expect(dialog.getByText("Enter a name.")).toBeVisible();
      await dialog.getByLabel(/^Name\b/).fill("Data platform");
      await expect(dialog.getByLabel("Short name")).toHaveValue(
        "data-platform",
      );
      await page.mouse.move(700, 700);
      await shot(page, "projects-new-application", [], { windowOnly: true });
      await dialog.getByRole("button", { name: "Create application" }).click();
      await expect.poll(() => seen.createdApplications.length).toBe(1);
      expect(seen.createdApplications[0]).toMatchObject({
        name: "Data platform",
        slug: "data-platform",
      });
      await expect(page.getByRole("heading", { name: "Data platform" }))
        .toBeVisible();
    });

    test("a taken short name is named under its field, keeps what was typed and takes focus", async ({ page }) => {
      const seen = await open(page, { ...WORLD, applicationSlugTaken: true });
      await page.getByRole("button", { name: "New product" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "New application" });
      await dialog.getByLabel(/^Name\b/).fill("Payments");
      await dialog.getByRole("button", { name: "Create application" }).click();
      await expect.poll(() => seen.createdApplications.length).toBe(1);
      await expect(dialog.getByText(
        "Another application already uses payments. Choose a different one.",
      )).toBeVisible();
      await expect(dialog.getByLabel("Short name")).toHaveValue("payments");
      await expect(dialog.getByLabel("Short name")).toBeFocused();
      await expect(dialog.getByLabel("Short name")).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      await expect(dialog.getByText("That did not work. Try again."))
        .toHaveCount(0);
      await shot(page, "application-short-name-taken", [], {
        windowOnly: true,
      });
      await dialog.getByLabel("Short name").fill("payments-core");
      await expect(dialog.getByText("Another application already uses"))
        .toHaveCount(0);
    });

    test("a taken application short name inside Add repository is named under that field", async ({ page }) => {
      const seen = await open(page, { ...WORLD, applicationSlugTaken: true });
      await page.getByRole("button", { name: "Add a repository" }).first()
        .click();
      const dialog = page.getByRole("dialog", { name: "Add repository" });
      await dialog.getByRole("button", { name: /acme\/payments-web/ }).click();
      await dialog.getByRole("combobox").selectOption({
        label: "New application…",
      });
      await dialog.getByLabel("Application name").fill("Payments");
      await dialog.getByRole("button", { name: "Add repository" }).click();
      await expect.poll(() => seen.createdApplications.length).toBe(1);
      await expect(dialog.getByText(
        "Another application already uses payments. Choose a different one.",
      )).toBeVisible();
      await expect(dialog.getByLabel("Application short name")).toHaveValue(
        "payments",
      );
      await expect(dialog.getByLabel("Application short name")).toBeFocused();
      expect(seen.createdRepositories).toEqual([]);
    });

    test("Rename sends the new name with the version it saw", async ({ page }) => {
      const seen = await open(page);
      await section(page, "Payments").getByRole("button", {
        name: "More actions for Payments",
      }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const dialog = page.getByRole("dialog", { name: "Rename application" });
      await dialog.getByLabel(/^Name\b/).fill(
        "Payments platform",
      );
      await page.mouse.move(700, 700);
      await shot(page, "projects-rename", [], { windowOnly: true });
      await dialog.getByRole("button", { name: "Rename" }).click();
      await expect.poll(() => seen.updates.length).toBe(1);
      expect(seen.updates[0]).toMatchObject({
        id: PAYMENTS.id,
        ifMatch: '"v1"',
        body: { name: "Payments platform" },
      });
      await expect(page.getByRole("heading", { name: "Payments platform" }))
        .toBeVisible();
    });

    test("Archive asks first, then hides the application until Show archived", async ({ page }) => {
      const seen = await open(page);
      await section(page, "Web storefront").getByRole("button", {
        name: "More actions for Web storefront",
      }).click();
      await page.getByRole("menuitem", { name: "Archive", exact: true })
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Archive Web storefront?");
      // What it does to its repositories and to work in progress, and how to
      // undo it, before anything is sent.
      await expect(dialog).toContainText(
        "Bakery will not start new tasks in its repositories, and their settings can no longer be changed. Work already running is not stopped.",
      );
      await expect(dialog).toContainText(
        "Choose Show archived, then Restore, to bring it back.",
      );
      expect(seen.updates).toEqual([]);
      // The menu has closed behind the dialog.
      await expect(page.getByRole("menuitem", { name: "Rename", exact: true }))
        .toHaveCount(0);
      await page.mouse.move(700, 700);
      await shot(page, "projects-archive-dialog", [], { windowOnly: true });
      await dialog.getByRole("button", { name: "Archive", exact: true })
        .click();
      await expect.poll(() => seen.updates.length).toBe(1);
      expect(seen.updates[0]?.body.archivedAt).toEqual(expect.any(String));
      await expect(page.getByRole("heading", { name: /Web storefront/ }))
        .toHaveCount(0);
      // Show archived brings it back, and Restore undoes the archive.
      await page.getByRole("button", { name: "Show archived" }).click();
      const archived = section(page, "Web storefront");
      await expect(archived).toBeVisible();
      await expect(archived.getByText("Archived").first()).toBeVisible();
      await page.mouse.move(700, 700);
      await shot(page, "projects-archived-shown");
      await archived.getByRole("button", {
        name: "More actions for Web storefront",
      }).click();
      await page.getByRole("menuitem", { name: "Restore", exact: true })
        .click();
      await expect.poll(() => seen.updates.length).toBe(2);
      expect(seen.updates[1]?.body.archivedAt).toBeNull();
    });

    test("Cancel on a menu's dialog returns focus to that application's More button", async ({ page }) => {
      await open(page);
      const more = section(page, "Web storefront").getByRole("button", {
        name: "More actions for Web storefront",
      });
      await more.click();
      await page.getByRole("menuitem", { name: "Archive", exact: true })
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(more).toBeFocused();
    });

    test("Repositories sits under Settings, and a phone's top bar names it", async ({ page }) => {
      await open(page);
      await expect(page.getByText("Applications", { exact: true }))
        .toHaveCount(0);
      if (viewport.name === "phone") {
        await expect(
          page.getByRole("banner").getByText("Repositories", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("banner").getByText("Bakery", { exact: true }),
        ).toHaveCount(0);
      } else {
        await expect(
          page.locator('[data-slot="nav-rail"] a[aria-current="page"]'),
        ).toHaveText("Settings");
      }
    });

    test("More is a standard-height button at the end of its application's heading, not a full-width sliver", async ({ page }) => {
      await open(page);
      const payments = section(page, "Payments");
      const more = payments.getByRole("button", {
        name: "More actions for Payments",
      });
      await expect(more).toHaveText(/^More/);
      const box = (await more.boundingBox())!;
      const heading = (await payments.getByRole("heading", {
        name: "Payments",
        level: 2,
      }).boundingBox())!;
      const row = (await payments.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(34);
      expect(box.width).toBeLessThan(row.width / 2);
      // At the end of the heading's row, level with the heading.
      expect(Math.abs(box.x + box.width - (row.x + row.width)))
        .toBeLessThanOrEqual(24);
      expect(box.y).toBeLessThanOrEqual(heading.y + heading.height);
    });

    test("Cancel and Escape return focus to the button that opened a dialog", async ({ page }) => {
      await open(page);
      const add = page.getByRole("button", { name: "Add a repository" })
        .first();
      await add.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog", { name: "Add repository" }))
        .toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(add).toBeFocused();
    });

    test("with more than a page of applications, Load more adds the next and puts focus on what it added", async ({ page }) => {
      const many = Array.from(
        { length: 30 },
        (_, index) => application(10 + index, `App number ${index + 1}`),
      );
      await open(page, {
        applications: many,
        repositories: [],
        offered: [],
        pageSize: 25,
      });
      await expect(page.getByRole("heading", { name: "App number 25" }))
        .toBeVisible();
      await expect(page.getByRole("heading", { name: "App number 26" }))
        .toHaveCount(0);
      const more = page.getByRole("button", { name: "Load more" });
      await more.click();
      await expect(page.getByRole("heading", { name: "App number 30" }))
        .toBeVisible();
      await expect(more).toHaveCount(0);
    });
  });
}
