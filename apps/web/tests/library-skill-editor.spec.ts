import { expect, type Page, test } from "@playwright/test";
import { SKILL_FILE_STORAGE_UNCONFIGURED } from "@bakery/contracts/skill-storage-reasons";
import { registerPageHealth } from "./helpers/page-health.ts";
import { expectBackSkipsDeadEnd } from "./helpers/dead-end.ts";
import { still } from "./helpers/stills.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import { EDIT, skillEditorFixture } from "./helpers/skill-editor-fixture.ts";

const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];

registerPageHealth(test);

const EDITOR = `/library/skills/${EDIT.skill}/edit`;
const SKILL = `/library/skills/${EDIT.skill}`;

const decode = (value: unknown) =>
  Buffer.from(String(value), "base64").toString("utf8");

const rowMenu = async (page: Page, name: string, action: string) => {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("button", { name: action, exact: true }).click();
};

const openFile = async (page: Page, name: string) => {
  await page.getByRole("button", { name: `Open ${name}` }).click();
  await expect(
    page.getByRole("textbox", { name: `Text of ${name}` }),
  ).toBeVisible();
};

const typeInto = async (page: Page, name: string, text: string) => {
  const box = page.getByRole("textbox", { name: `Text of ${name}` });
  await box.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900, phone: false },
    { name: "phone", width: 390, height: 844, phone: true },
  ]
) {
  test.describe(`${viewport.name}: editing a skill`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a skill that is not there says so, and Back to Skills leaves the dead end", async ({ page }) => {
      await skillEditorFixture(page);
      const missing = "00000000-0000-4000-8000-000000009999";
      await page.goto(SKILL);
      await page.goto(`/library/skills/${missing}/edit`);
      await expect(page.getByText("This skill is not here")).toBeVisible();
      await page.getByRole("button", { name: "Back to Skills" }).click();
      await expect(page).toHaveURL(new RegExp(`/library/skills/${missing}$`));
      await expectBackSkipsDeadEnd(page, new RegExp(missing));
    });

    test("the editor says what the draft is based on, groups its files and counts its size", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await expect(page.getByText("Draft · based on version 2")).toBeVisible();
      await expect(
        page.getByText(
          "Nothing changes for workflows until you publish.",
        ),
      ).toBeVisible();
      const files = page.getByTestId("skill-editor-files");
      await expect(files.getByText("Instructions", { exact: true }))
        .toBeVisible();
      await expect(files.getByText("Other files", { exact: true }))
        .toBeVisible();
      await expect(files.getByRole("button", { name: "Open SKILL.md" }))
        .toBeVisible();
      await expect(files.getByRole("button", { name: "Open assets/logo.bin" }))
        .toBeVisible();
      await expect(page.getByTestId("skill-editor-size")).toHaveText(
        "143 bytes of 10 MB · 3 of 256 files",
      );
      await expect(page.getByLabel("Instructions file")).toHaveValue(
        "SKILL.md",
      );
      await page.mouse.move(700, 700);
      await still(page, "skill-editor");
    });

    test("typing saves the file by itself, each save carrying the latest draft version", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await openFile(page, "SKILL.md");
      await typeInto(page, "SKILL.md", "First text");
      await expect(page.getByTestId("skill-editor-save")).toContainText(
        "Saved",
      );
      await typeInto(page, "SKILL.md", "Second text");
      await expect.poll(() =>
        calls.filter((call) => call.path.endsWith("/draft/files")).length
      ).toBe(2);
      const saves = calls.filter((call) => call.path.endsWith("/draft/files"));
      expect(saves.map((call) => call.ifMatch)).toEqual(['"v1"', '"v2"']);
      expect(decode(saves[0]!.body!.contentBase64)).toBe("First text");
      expect(decode(saves[1]!.body!.contentBase64)).toBe("Second text");
      expect(saves[0]!.body!.path).toBe("SKILL.md");
      expect(saves[0]!.body!.mediaType).toBe("text/markdown");
    });

    test("Add file refuses a name that differs only in capitals, then adds a runnable script", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Add file" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("File name").fill("skill.MD");
      await dialog.getByRole("button", { name: "Add file" }).click();
      await expect(dialog).toContainText(
        "A file with this name already exists.",
      );
      await dialog.getByLabel("File name").fill("scripts/check.sh");
      await dialog.getByRole("checkbox", { name: "This file can be run" })
        .check();
      await dialog.getByRole("button", { name: "Add file" }).click();
      await expect(dialog).toHaveCount(0);
      const save = calls.find((call) => call.path.endsWith("/draft/files"));
      expect(save!.body).toMatchObject({
        path: "scripts/check.sh",
        mediaType: "text/x-shellscript",
        isExecutable: true,
      });
      if (viewport.phone) {
        await expect(
          page.getByRole("textbox", { name: "Text of scripts/check.sh" }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await expect(
        page.getByTestId("skill-editor-files").getByRole("button", {
          name: "Open scripts/check.sh",
        }),
      ).toBeVisible();
    });

    test("Remove is undone from the toast, and the instructions file is not removed", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await rowMenu(page, "SKILL.md", "Remove");
      await expect(page.getByText("Choose another instructions file first."))
        .toBeVisible();
      expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
      await rowMenu(page, "examples/good-answer.md", "Remove");
      await expect(page.getByTestId("skill-editor-removed")).toContainText(
        "Removed examples/good-answer.md.",
      );
      expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect.poll(() =>
        calls.filter((call) => call.path.endsWith("/draft/files")).length
      ).toBe(1);
      const back = calls.find((call) => call.path.endsWith("/draft/files"));
      expect(back!.body!.path).toBe("examples/good-answer.md");
      expect(decode(back!.body!.contentBase64)).toBe(
        "A short, clear answer.\n",
      );
    });

    test("Rename moves the file in one step", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await openFile(page, "examples/good-answer.md");
      if (viewport.phone) {
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await rowMenu(page, "examples/good-answer.md", "Rename");
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("File name").fill("examples/best-answer.md");
      await dialog.getByRole("button", { name: "Rename" }).click();
      await expect(dialog).toHaveCount(0);
      const rename = calls.find((call) => call.path.endsWith("/files/rename"));
      expect(rename!.body).toMatchObject({
        path: "examples/good-answer.md",
        newPath: "examples/best-answer.md",
      });
      await expect(
        page.getByRole("textbox", { name: "Text of examples/best-answer.md" }),
      ).toBeFocused();
    });

    test("leaving with a file not saved yet asks, and Stay keeps the text", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(SKILL);
      await page.getByRole("button", { name: "Continue editing" }).click();
      await openFile(page, "SKILL.md");
      await typeInto(page, "SKILL.md", "Typed and left");
      await page.evaluate(() => history.back());
      const ask = page.getByRole("alertdialog");
      await expect(ask).toContainText("Leave the editor?");
      await expect(ask).toContainText(
        "What you just typed may not be saved yet.",
      );
      await ask.getByRole("button", { name: "Stay" }).click();
      await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
      await expect(page.getByTestId("skill-editor-save")).toContainText(
        "Saved",
      );
      expect(
        calls.some((call) =>
          decode(call.body?.contentBase64) ===
            "Typed and left"
        ),
      ).toBe(true);
    });

    test("after Publish the skill page shows the new version and no draft", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(SKILL);
      await expect(page.getByText("Version 2").first()).toBeVisible();
      await page.getByRole("button", { name: "Continue editing" }).click();
      await page.getByRole("button", { name: "Publish" }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Publish",
      }).click();
      await expect(page).toHaveURL(new RegExp(`${SKILL}$`));
      await expect(page.getByRole("button", { name: "Edit", exact: true }))
        .toBeVisible();
      await expect(page.getByRole("button", { name: "Continue editing" }))
        .toHaveCount(0);
      await expect(page.getByText("Version 3").first()).toBeVisible();
    });

    test("a Markdown file is written beside or behind its preview", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      const box = page.getByRole("textbox", { name: "Text of SKILL.md" });
      const preview = page.getByTestId("skill-editor-preview");
      await typeInto(
        page,
        "SKILL.md",
        "---\nname: a\ndescription: b\n---\n## Purpose",
      );
      if (viewport.phone) {
        await expect(preview).toHaveCount(0);
        await page.getByText("Preview", { exact: true }).click();
        await expect(box).toBeHidden();
      } else {
        await expect(page.getByRole("radio", { name: "Preview" }))
          .toHaveCount(0);
        const written = (await box.boundingBox())!;
        const shown = (await preview.boundingBox())!;
        expect(shown.x).toBeGreaterThan(written.x + written.width);
        expect(Math.abs(shown.width - written.width)).toBeLessThan(40);
      }
      await expect(preview.getByRole("heading", { name: "Purpose" }))
        .toBeVisible();
      const summary = page.getByTestId("skill-editor-preview-front-matter");
      await expect(summary).toContainText("Name");
      await expect(summary).toContainText("Description");
      await expect(preview).not.toContainText("---");
      await still(page, "skill-editor-write-preview");
      if (viewport.phone) {
        await page.getByText("Write", { exact: true }).click();
      }
      await expect(box).toContainText("## Purpose");
      await box.click();
      await page.keyboard.press("ControlOrMeta+Z");
      await expect(box).not.toContainText("## Purpose");
    });

    test("a fenced block in the preview is coloured by its language", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text: '# House style\n\n```sh\necho "hello" # a comment\n```\n',
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      if (viewport.phone) {
        await openFile(page, "SKILL.md");
        await page.getByText("Preview", { exact: true }).click();
      }
      const code = page.getByTestId("skill-editor-preview").locator("pre code");
      await expect(code).toContainText('echo "hello" # a comment');
      await expect(code.locator(".ui-syntax-string")).toHaveText('"hello"');
      await expect(code.locator(".ui-syntax-comment")).toHaveText(
        "# a comment",
      );
      await still(page, "skill-editor-preview-code");
    });

    test("a problem is marked in the gutter and under the text, and its row puts the caret there", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text:
            "---\nname: house\ndescription: Use when: this goes wrong\n---\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      const row = page.getByTestId("skill-editor-problems").getByRole(
        "button",
        {
          name: /SKILL.md · line 3, column 22/,
        },
      );
      await expect(row).toContainText("The colon after");
      await row.click();
      const editor = page.getByTestId("skill-editor-text");
      await expect(
        editor.locator(".ui-code-editor__glyph[data-tone='danger']:visible"),
      )
        .toHaveCount(1);
      const mark = editor.locator(
        ".ui-code-editor__problem[data-tone='danger']",
      );
      await expect(mark).toHaveCSS("text-decoration-line", "underline");
      await expect(mark).toHaveCSS("text-decoration-style", "wavy");
      await still(page, "skill-editor-problem-marks");
      await page.keyboard.type("X");
      await expect(editor.locator(".cm-line").nth(2)).toContainText(
        "description: Use whenX: this goes wrong",
      );
    });

    test("a mark's tip says what is wrong beside the line and goes on Escape", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text:
            "---\nname: house\ndescription: Use when: this goes wrong\n---\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      await page.getByTestId("skill-editor-problems").getByRole("button", {
        name: /SKILL.md · line 3, column 22/,
      }).click();
      const editor = page.getByTestId("skill-editor-text");
      const trigger = editor.locator(".ui-code-editor__tip-trigger");
      const tip = editor.getByRole("tooltip");
      await expect(tip).toBeHidden();
      await trigger.hover();
      await expect(tip).toContainText("line 3, column 22");
      await expect(tip).toContainText("The colon after");
      await still(page, "skill-editor-mark-tip");
      await trigger.click();
      await expect(tip).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
    });

    test("Escape closes a tip opened by hovering while the pointer stays and the caret keeps its place", async ({ page }) => {
      test.skip(viewport.phone, "hovering is a pointer interaction");
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text:
            "---\nname: house\ndescription: Use when: this goes wrong\n---\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      await page.getByTestId("skill-editor-problems").getByRole("button", {
        name: /SKILL.md · line 3, column 22/,
      }).click();
      const editor = page.getByTestId("skill-editor-text");
      const tip = editor.getByRole("tooltip");
      await editor.locator(".ui-code-editor__tip-trigger").hover();
      await expect(tip).toBeVisible();
      await editor.locator(".cm-content").focus();
      await page.keyboard.press("Escape");
      await expect(tip).toBeHidden();
      await expect(editor.locator(".cm-content")).toBeFocused();
    });

    test("the glyph answers a tap over at least 44 by 44 px on a touch screen", async ({ page }) => {
      test.skip(!viewport.phone, "the larger target is for touch screens");
      await page.goto("about:blank");
      test.skip(
        !(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)),
        "the larger target is for touch screens",
      );
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text:
            "---\nname: house\ndescription: Use when: this goes wrong\n---\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      await page.getByTestId("skill-editor-problems").getByRole("button", {
        name: /SKILL.md · line 3, column 22/,
      }).click();
      const glyph = page.getByTestId("skill-editor-text").locator(
        ".ui-code-editor__tip-trigger .ui-code-editor__glyph",
      );
      await expect(glyph).toBeVisible();
      const reach = await page.evaluate(() => {
        const trigger = document.querySelector(".ui-code-editor__tip-trigger")!;
        const box = trigger.querySelector(".ui-code-editor__glyph")!
          .getBoundingClientRect();
        const answers = (x: number, y: number) =>
          trigger.contains(document.elementFromPoint(x, y));
        const centreX = box.left + box.width / 2;
        const centreY = box.top + box.height / 2;
        let wide = 0;
        let tall = 0;
        for (let step = -40; step <= 40; step += 1) {
          if (answers(centreX + step, centreY)) wide += 1;
          if (answers(centreX, centreY + step)) tall += 1;
        }
        return { wide, tall };
      });
      expect(reach.tall).toBeGreaterThanOrEqual(44);
      expect(reach.wide).toBeGreaterThanOrEqual(44);
    });

    test("a file that is not Markdown has numbered lines and no preview", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "scripts/check.sh",
          text: "echo one\necho two\n",
          mediaType: "text/x-shellscript",
        }],
      });
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "scripts/check.sh");
      const editor = page.getByTestId("skill-editor-text");
      await expect(editor).toHaveAttribute("data-language", "shell");
      await expect(editor.locator(".cm-lineNumbers")).toBeVisible();
      await expect(page.getByTestId("skill-editor-preview")).toHaveCount(0);
      await still(page, "skill-editor-script");
    });

    test("choosing a problem puts the caret on its line", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{ path: "SKILL.md", text: "one\ntwo\nthree\nfour\n" }],
        problems: [{
          file: "SKILL.md",
          line: 3,
          code: "missing_file",
          message: "Something on line three.",
        }],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      await page.getByRole("button", { name: /^SKILL\.md · line 3/ }).click();
      const box = page.getByRole("textbox", { name: "Text of SKILL.md" });
      await expect(box).toBeFocused();
      await expect(page.getByTestId("skill-editor-problems")).toHaveCount(
        viewport.phone ? 0 : 1,
      );
      const marks = box.locator(".ui-code-editor__problem").filter({
        hasText: /three|HERE/,
      });
      await expect(marks).toHaveText("three");
      await still(page, "skill-editor-problem-line");
      await page.keyboard.type("HERE ");
      await expect(box).toContainText("HERE three");
      await expect(marks).toHaveCount(0);
    });

    test("a missing licence names the field in the next step", async ({ page }) => {
      await skillEditorFixture(page, {
        license: null,
        problems: [{
          file: null,
          line: null,
          code: "license",
          message: "Add a licence.",
        }],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish", exact: true }).click();
      await expect(
        page.getByTestId("skill-editor-problems").getByRole("status"),
      ).toContainText("Fix 1 problem to publish. Next: add a licence");
      await still(page, "skill-editor-licence-next");
    });

    test("typing the licence then pressing Publish once saves it and asks to publish", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, { license: null });
      await page.goto(EDITOR);
      await page.getByRole("textbox", { name: "Licence" }).fill("MIT");
      await page.getByRole("button", { name: "Publish" }).click();
      await expect(page.getByRole("alertdialog")).toContainText(
        "Publish version 3?",
      );
      expect(calls.some((call) => call.method === "PATCH")).toBe(true);
      await still(page, "skill-editor-licence-publish");
    });

    test("a draft with nothing to fix says it is ready to publish", async ({ page }) => {
      await skillEditorFixture(page, { license: null });
      await page.goto(EDITOR);
      await page.getByRole("textbox", { name: "Licence" }).fill("MIT");
      await expect(
        page.getByTestId("skill-editor-problems").getByRole("status"),
      )
        .toHaveText("Ready to publish.");
    });

    const refusedAfterMit = async (page: Page) => {
      const fixture = await skillEditorFixture(page, { license: null });
      await page.goto(EDITOR);
      const field = page.getByRole("textbox", { name: "Licence" });
      await field.fill("MIT");
      await field.press("Tab");
      await expect.poll(() => fixture.state.license).toBe("MIT");
      await field.fill("Acme © 2026");
      return fixture;
    };
    const actionSent = (
      calls: readonly { method: string; path: string }[],
    ) =>
      calls.some((call) =>
        call.path.endsWith("/check") || call.path.endsWith("/publish")
      );

    for (const action of ["Publish"]) {
      test(`a refused licence keeps its alert when ${action} is pressed twice`, async ({ page }) => {
        const { calls, state } = await refusedAfterMit(page);
        const button = page.getByRole("button", { name: action, exact: true });
        await button.click();
        await expect(page.getByRole("alert")).toBeVisible();
        await button.click();
        await expect(button).toBeEnabled();
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        expect(actionSent(calls)).toBe(false);
        await still(page, "skill-editor-licence-refused");
        expect(state.license).toBe("MIT");
      });

      test(`a refused licence saved on leaving the field keeps its alert when ${action} is pressed later`, async ({ page }) => {
        await page.clock.install();
        const { calls, state } = await refusedAfterMit(page);
        await page.getByRole("textbox", { name: "Licence" }).press("Tab");
        await expect(page.getByRole("alert")).toBeVisible();
        await page.clock.runFor(3000);
        const button = page.getByRole("button", { name: action, exact: true });
        await button.click();
        await expect(button).toBeEnabled();
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        expect(actionSent(calls)).toBe(false);
        expect(state.license).toBe("MIT");
      });
    }

    test("a refused licence corrected then Publish pressed once publishes the corrected licence", async ({ page }) => {
      const { state } = await refusedAfterMit(page);
      const field = page.getByRole("textbox", { name: "Licence" });
      await field.press("Tab");
      await expect(page.getByRole("alert")).toBeVisible();
      await field.fill("Apache-2.0");
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Publish version 3?");
      await expect(page.getByRole("alert")).toHaveCount(0);
      await dialog.getByRole("button", { name: "Publish" }).click();
      await expect.poll(() => state.publishedLicense).toBe("Apache-2.0");
    });

    test("typing in a refused licence field clears its alert", async ({ page }) => {
      await refusedAfterMit(page);
      const field = page.getByRole("textbox", { name: "Licence" });
      await field.press("Tab");
      await expect(page.getByRole("alert")).toHaveText(
        "That licence wasn't accepted. Use 1 to 200 printable characters, such as MIT.",
      );
      await expect(field).toBeFocused();
      await field.pressSequentially("A");
      await expect(page.getByRole("alert")).toHaveCount(0);
    });

    test("a publish conflict that is not a name does not blame the name", async ({ page }) => {
      await skillEditorFixture(page, { publishFailure: { status: 409 } });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Publish" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("alert")).not.toContainText("name");
    });

    test("publishing a draft with nothing changed says so and keeps Publish ready", async ({ page }) => {
      await skillEditorFixture(page, {
        publishFailure: { status: 409, reason: "draft_unchanged" },
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: "Publish" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("alert")).toHaveText(
        "This draft matches a version you already published, so there is nothing to publish. Change a file or setting first.",
      );
      await expect(page.getByRole("button", { name: "Publish" })).toBeEnabled();
      await still(page, "skill-editor-publish-unchanged");
    });

    for (
      const { name, reason, message } of [
        {
          name:
            "missing skill storage names the setup without offering a retry",
          reason: SKILL_FILE_STORAGE_UNCONFIGURED,
          message:
            "This Bakery server isn't set up to store skill files, so skills can't be published. Ask whoever runs the server to set BAKERY_SKILL_FILE_ROOT.",
        },
        {
          name: "an unrelated publish dependency failure keeps the retry hint",
          reason: "draft_worker_pool_busy",
          message:
            "That did not work and nothing changed. Try again in a moment.",
        },
      ]
    ) {
      test(name, async ({ page }) => {
        await skillEditorFixture(page, {
          publishFailure: { status: 503, reason },
        });
        await page.goto(EDITOR);
        const publish = page.getByRole("button", {
          name: "Publish",
          exact: true,
        });
        await publish.click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByRole("button", { name: "Publish", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(page.getByRole("alert")).toHaveText(message);
        await expect(publish).toBeEnabled();
      });
    }

    test("typing the licence then pressing Discard changes once asks", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("textbox", { name: "Licence" }).fill("MIT");
      await page.getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByRole("alertdialog")).toContainText(
        "Discard this draft?",
      );
    });

    test("a file that is not text is replaced with a chosen one", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Open assets/logo.bin" }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Replace" }).click();
      await (await chooser).setFiles({
        name: "new.bin",
        mimeType: "application/octet-stream",
        buffer: Buffer.from([1, 2, 3]),
      });
      await expect.poll(() =>
        calls.find((call) => call.path.endsWith("/draft/files"))?.body
      ).toMatchObject({ path: "assets/logo.bin", contentBase64: "AQID" });
    });

    test("an uploaded picture keeps its bytes and is never opened as text", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Add file" }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Upload files" }).click();
      await (await chooser).setFiles({
        name: "shot.png",
        mimeType: "image/png",
        buffer: Buffer.from(PNG),
      });
      await expect.poll(() =>
        calls.find((call) => call.path.endsWith("/draft/files"))?.body
      ).toMatchObject({
        path: "shot.png",
        mediaType: "image/png",
        contentBase64: Buffer.from(PNG).toString("base64"),
      });
      const row = page.getByRole("button", { name: "Open shot.png" });
      await expect(row).toBeFocused();
      await row.press("Enter");
      await expect(page.getByRole("button", { name: "Replace" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Text of shot.png" }))
        .toHaveCount(0);
    });

    test("the front matter folds to one line, keeps line numbers, and opens when it needs a look", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text: "---\nname: house\ndescription: Use when asked\n---\n# House\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      const bar = page.locator(".ui-code-fold");
      await expect(bar).toContainText(
        "Front matter · lines 1–4 · name, description",
      );
      await expect(page.locator(".cm-content")).not.toContainText(
        "description: Use when asked",
      );
      await expect(page.locator(".cm-lineNumbers")).toContainText("5");
      await still(page, "skill-editor-front-matter-folded");
      await bar.getByRole("button", { name: "Show" }).click();
      await still(page, "skill-editor-front-matter-open");
      await expect(page.locator(".cm-content")).toContainText(
        "description: Use when asked",
      );
      await bar.getByRole("button", { name: "Hide" }).click();
      await expect(page.locator(".cm-content")).not.toContainText(
        "description: Use when asked",
      );
    });

    test("an upload that skips files says why, one line a reason, and adds the rest", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Add file" }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Upload files" }).click();
      const text = (name: string) => ({
        name,
        mimeType: "text/markdown",
        buffer: Buffer.from("x"),
      });
      await (await chooser).setFiles([
        text("skill.md"),
        text("scripts\\check.md"),
        text("notes.md"),
      ]);
      const notice = page.getByText("2 files were not added.");
      await expect(notice).toBeVisible();
      const lines = notice.locator("xpath=ancestor::*[self::div][1]");
      await expect(lines).toContainText(
        "Already in this skill: skill.md. Rename the file on your computer, or remove the one here first.",
      );
      await expect(lines).toContainText(
        "These names use a character a skill file can't have, such as a backslash: scripts\\check.md. Rename the files, then add them.",
      );
      await still(page, "skill-editor-upload-skipped");
      await expect.poll(() =>
        calls.filter((call) => call.path.endsWith("/draft/files")).map((call) =>
          (call.body as { path: string }).path
        )
      ).toEqual(["notes.md"]);
    });

    test("a file stored as text that is not text offers Replace, not the editor", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, {
        files: [
          { path: "SKILL.md", text: "# House style\n" },
          {
            path: "assets/shot.png",
            text: "",
            bytes: PNG,
            mediaType: "text/plain",
          },
        ],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Open assets/shot.png" }).click();
      await expect(page.getByRole("button", { name: "Replace" })).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Text of assets/shot.png" }),
      ).toHaveCount(0);
      expect(calls).toHaveLength(0);
    });

    test("Replace and renaming a file that is not text keep focus on the file", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Open assets/logo.bin" }).click();
      const replace = page.getByRole("button", { name: "Replace" });
      const chooser = page.waitForEvent("filechooser");
      await replace.click();
      await (await chooser).setFiles({
        name: "new.bin",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(PNG),
      });
      await expect(replace).toBeFocused();
      const back = page.getByRole("button", { name: "Back to files" });
      if (await back.isVisible()) await back.click();
      await rowMenu(page, "assets/logo.bin", "Rename");
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("File name").fill("assets/mark.bin");
      await dialog.getByRole("button", { name: "Rename" }).click();
      await expect(replace).toBeFocused();
    });

    test("Undo puts focus on the file it brought back", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await rowMenu(page, "examples/good-answer.md", "Remove");
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(
        page.getByRole("button", { name: "Open examples/good-answer.md" }),
      ).toBeFocused();
    });

    test("a long name stays on one line, cut in the middle, with the whole name on hover", async ({ page }) => {
      const long =
        "references/a-very-long-file-name-that-keeps-going-for-the-refund-team.md";
      await skillEditorFixture(page, {
        files: [
          { path: "SKILL.md", text: "# House style\n" },
          { path: long, text: "" },
        ],
      });
      await page.goto(EDITOR);
      const name = page.getByTitle(long);
      await expect(name).toBeVisible();
      await expect(name).toContainText("fund-team.md");
      const line = await page.getByText("SKILL.md", { exact: true }).first()
        .boundingBox();
      const shown = await name.boundingBox();
      expect(shown!.height).toBeLessThanOrEqual(line!.height + 1);
      await still(page, "skill-editor-long-name");
    });

    test("a skill published here says it was written here, with its licence", async ({ page }) => {
      const source = "00000000-0000-4000-8000-000000000799";
      await skillEditorFixture(page, { sourceId: source });
      await page.route(
        `**/v1/skill-sources/${source}`,
        (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              id: source,
              name: "Quarterly release notes",
              sourceType: "local_bundle",
              locator: `bakery://organizations/x/skills/${EDIT.skill}`,
              publisher: null,
              license: "MIT",
              lastCheckedAt: null,
              enabled: true,
              createdAt: "2026-11-01T00:00:00.000Z",
              updatedAt: "2026-11-01T00:00:00.000Z",
              version: 1,
            }),
          }),
      );
      await page.goto(SKILL);
      await expect(page.getByText("Written here")).toBeVisible();
      await expect(page.getByText(/bakery:\/\//)).toHaveCount(0);
      await expect(page.getByText("MIT")).toBeVisible();
    });

    test("problems are counted once, grouped and can be hidden", async ({ page }) => {
      await skillEditorFixture(page, {
        problems: [
          {
            file: "SKILL.md",
            line: 3,
            code: "missing_file",
            message: 'The instructions mention "examples/long.md".',
          },
          {
            file: null,
            line: null,
            code: "license",
            message: "The manifest needs a license.",
          },
        ],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const list = page.getByTestId("skill-editor-problems");
      await expect(list.getByRole("status")).toContainText(
        "Fix 2 problems to publish.",
      );
      await expect(page.getByText(/\d+ problems?/)).toHaveCount(1);
      await expect(list.getByRole("heading", { name: "Fix before publishing" }))
        .toBeVisible();
      const rows = list.getByRole("listitem");
      await expect(rows).toHaveCount(2);
      for (const row of await rows.all()) {
        await expect(row).toHaveAttribute("data-tone", "danger");
        await expect(row.locator('[data-variant="error"]')).toHaveCount(1);
      }
      await still(page, "skill-editor-problems-danger");
      await list.getByRole("button", { name: /^Skill settings · Licence/ })
        .click();
      await expect(page.getByRole("textbox", { name: "Licence" }))
        .toBeFocused();
      await list.getByRole("button", { name: "Hide list" }).click();
      await expect(rows).toHaveCount(0);
      await list.getByRole("button", { name: "Show all (2)" }).click();
      await expect(rows).toHaveCount(2);
    });

    test("a draft with no problems says it is ready to publish", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await expect(
        page.getByTestId("skill-editor-problems").getByRole("status"),
      )
        .toHaveText("Ready to publish.");
      await still(page, "skill-editor-no-problems");
    });

    test("Publish checks first and, with problems, publishes nothing and moves focus to the list", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, {
        problems: [
          {
            file: "SKILL.md",
            line: 3,
            code: "missing_file",
            message:
              'The instructions mention "examples/long.md", which is not in this skill.',
          },
          {
            file: null,
            line: null,
            code: "too_large",
            message: "This skill is larger than the limit of 10 MB.",
          },
        ],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const list = page.getByTestId("skill-editor-problems");
      await expect(list.getByRole("status")).toContainText(
        "Fix 2 problems to publish.",
      );
      await expect(list.getByRole("status")).toBeFocused();
      const rows = list.getByRole("listitem");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("SKILL.md · line 3");
      await expect(rows.first()).toContainText(
        'The instructions mention "examples/long.md", which is not in this skill.',
      );
      await expect(rows.last()).toContainText("The whole skill");
      await expect(rows.last()).toContainText(
        "This skill is larger than the limit of 10 MB.",
      );
      await expect(rows.last().getByRole("button")).toHaveCount(0);
      expect(calls.some((call) => call.path.endsWith("/publish"))).toBe(false);
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await openFile(page, "SKILL.md");
      await typeInto(page, "SKILL.md", "Changed");
      await expect(page.getByTestId("skill-editor-save")).toContainText(
        "Saved",
      );
      if (viewport.phone) {
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await expect(
        page.getByText('The instructions mention "examples/long.md"'),
      ).toHaveCount(0);
      await still(page, "skill-editor-problems");
    });

    test("each Add the file button keeps space above the next problem", async ({ page }) => {
      const missing = (path: string, line: number) => ({
        file: "SKILL.md",
        line,
        code: "referenced_file_missing",
        message: `The instructions mention "${path}".`,
        missingPath: path,
      });
      await skillEditorFixture(page, {
        problems: [
          missing("examples/long.md", 3),
          missing("examples/short.md", 4),
        ],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const list = page.getByTestId("skill-editor-problems");
      const button = list.getByRole("button", {
        name: "Add the file examples/long.md",
      });
      const next = list.getByRole("listitem").nth(1);
      await expect(next).toBeVisible();
      const above = (await button.boundingBox())!;
      const below = (await next.getByRole("button").first().boundingBox())!;
      expect(below.y - (above.y + above.height)).toBeGreaterThanOrEqual(8);
      await still(page, "skill-editor-two-missing");
    });

    test("Publish pressed with a file open shows what it found", async ({ page }) => {
      await skillEditorFixture(page, {
        problems: [{
          file: "SKILL.md",
          line: 3,
          code: "missing_file",
          message: 'The instructions mention "examples/long.md".',
        }],
      });
      await page.goto(EDITOR);
      for (const name of ["Publish"]) {
        await openFile(page, "SKILL.md");
        await page.getByRole("button", { name, exact: true }).click();
        await expect(page.getByTestId("skill-editor-problems")).toBeVisible();
        await page.reload();
      }
    });

    test("a problem about a missing file offers to add it", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, {
        problems: [{
          file: "SKILL.md",
          line: 3,
          code: "referenced_file_missing",
          message: 'The instructions mention "examples/long.md".',
          missingPath: "examples/long.md",
        }],
      });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const add = page.getByRole("button", {
        name: "Add the file examples/long.md",
      });
      await still(page, "skill-editor-add-missing");
      await add.click();
      await expect(
        page.getByRole("textbox", { name: "Text of examples/long.md" }),
      ).toBeFocused();
      await expect(add).toHaveCount(0);
      expect(
        calls.filter((call) => call.path.endsWith("/files")).at(-1)?.body,
      ).toMatchObject({ path: "examples/long.md", contentBase64: "" });
    });

    test("publishing a private skill that workflows use says they keep their version", async ({ page }) => {
      await skillEditorFixture(page, { scope: "personal" });
      await page.route(
        (url) => url.pathname.endsWith("/use-grants"),
        (route) =>
          route.fulfill({
            json: {
              items: [{
                id: "00000000-0000-4000-8000-000000000901",
                skillId: "00000000-0000-4000-8000-000000000902",
                skillVersionId: "00000000-0000-4000-8000-000000000903",
                revision: 2,
                workflowId: "00000000-0000-4000-8000-000000000904",
                workflowName: "Weekly digest",
                revisionDigest: "sha256:2222abcdef0123456789",
                stepPath: "/steps/0",
                grantedBy: "00000000-0000-4000-8000-000000000001",
                createdAt: "2026-11-18T09:00:00.000Z",
                version: 1,
              }],
              nextCursor: null,
            },
          }),
      );
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Version 3 becomes the one in use.");
      await expect(dialog).toContainText(
        "Workflows that use this skill keep the version they have. To give a workflow version 3, update its step; you will be asked to allow the new version.",
      );
      await expect(dialog).not.toContainText(/agent/i);
      await still(page, "skill-editor-publish-private");
    });

    test("Publish with no problems asks first, then opens the skill with the new version in use", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, {
        scope: "organization",
      });
      await page.goto(EDITOR);
      await expect(
        page.getByText(
          "Nothing changes for models or workflows until you publish.",
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Publish version 3?");
      await expect(dialog).toContainText(
        "Models that use this skill keep the version they have. To give them version 3, update each model.",
      );
      await still(page, "skill-editor-publish");
      await dialog.getByRole("button", { name: "Publish" }).click();
      await expect(page).toHaveURL(new RegExp(`${SKILL}$`));
      await expect(page.getByTestId("skill-toast")).toContainText(
        "Published version 3. It is now the one in use.",
      );
      const publish = calls.find((call) => call.path.endsWith("/publish"));
      expect(publish!.ifMatch).toBe('"v1"');
    });

    test("the published notice is gone once Edit opens the draft", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Publish",
      }).click();
      await expect(page).toHaveURL(new RegExp(`${SKILL}$`));
      await expect(page.getByTestId("skill-toast")).toContainText(
        "Published version 3.",
      );
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
      await expect(page.getByTestId("skill-toast")).toHaveCount(0);
    });

    test("the published notice goes the moment Edit is pressed, while the draft is still opening", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      await page.getByRole("alertdialog").getByRole("button", {
        name: "Publish",
      }).click();
      await expect(page.getByTestId("skill-toast")).toContainText(
        "Published version 3.",
      );
      await page.route(
        (url) => url.pathname.endsWith("/draft"),
        async (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          await new Promise((resolve) => setTimeout(resolve, 3000));
          return route.fallback();
        },
      );
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByTestId("skill-toast")).toHaveCount(0, {
        timeout: 1200,
      });
      await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
    });

    test("a draft changed somewhere else keeps the typed text until the latest is loaded", async ({ page }) => {
      const fixture = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await openFile(page, "SKILL.md");
      fixture.failNextSaveWithConflict();
      await typeInto(page, "SKILL.md", "My unsaved text");
      const notice = page.getByTestId("skill-editor-conflict");
      await expect(notice).toContainText(
        "This draft was changed somewhere else, so your last change to SKILL.md was not saved.",
      );
      await expect(
        page.getByRole("textbox", { name: "Text of SKILL.md" }),
      ).toContainText("My unsaved text");
      await still(page, "skill-editor-conflict");
      await notice.getByRole("button", { name: "Load the latest" }).click();
      await expect(notice).toHaveCount(0);
      await expect(
        page.getByRole("textbox", { name: "Text of SKILL.md" }),
      ).toContainText("Write in plain words.");
    });

    test("Discard changes asks, says what is lost, and removes the draft", async ({ page }) => {
      const { calls } = await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Discard changes" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Discard this draft?");
      await expect(dialog).toContainText(
        "Everything changed since version 2 is lost. Version 2 stays in use.",
      );
      await dialog.getByRole("button", { name: "Discard" }).click();
      await expect(page).toHaveURL(new RegExp(`${SKILL}$`));
      const gone = calls.find((call) => call.method === "DELETE");
      expect(gone!.ifMatch).toBe('"v1"');
    });

    test("a first publish says nothing uses the skill yet", async ({ page }) => {
      await skillEditorFixture(page, { baseRevision: null });
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Publish" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(
        "It becomes the version in use. Nothing uses this skill yet.",
      );
      await expect(dialog).not.toContainText("keep the version they have");
      await still(page, "skill-editor-first-publish");
    });

    test("a draft never published says the skill stays with no version", async ({ page }) => {
      await skillEditorFixture(page, { baseRevision: null });
      await page.goto(EDITOR);
      await expect(page.getByText("Draft · not published yet")).toBeVisible();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByRole("alertdialog")).toContainText(
        "The skill stays, with no version.",
      );
    });

    test("a skill with no draft offers to start one, and Edit says Continue editing once there is one", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, { hasDraft: false });
      await page.goto(SKILL);
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
      expect(calls.some((call) => call.path.endsWith("/draft"))).toBe(true);
      await page.goto(SKILL);
      await expect(
        page.getByRole("button", { name: "Continue editing" }),
      ).toBeVisible();
      const row = page.getByTestId("skill-draft-row");
      await expect(row).toContainText("Draft · ");
      await still(page, "skill-draft-row");
      await expect(row.getByRole("link")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Continue editing" }))
        .toHaveCount(1);
      await expect(page.getByRole("link", { name: "Continue editing" }))
        .toHaveCount(0);
    });

    test("opening the editor with no draft says so and starts one on request", async ({ page }) => {
      await skillEditorFixture(page, { hasDraft: false });
      await page.goto(EDITOR);
      await expect(page.getByText("No draft is open")).toBeVisible();
      await page.getByRole("button", { name: "Start a draft" }).click();
      await expect(page.getByText("Draft · based on version 2")).toBeVisible();
    });

    test("a private skill with no draft does not speak of agents", async ({ page }) => {
      await skillEditorFixture(page, { hasDraft: false });
      await page.goto(EDITOR);
      await expect(
        page.getByText(
          "Start a draft to change this skill. Nothing changes for workflows until you publish.",
        ),
      ).toBeVisible();
    });

    test("someone who may not edit it is told so", async ({ page }) => {
      await skillEditorFixture(page, { draftStatus: 403 });
      await page.goto(EDITOR);
      await expect(page.getByText("You cannot edit this skill")).toBeVisible();
    });

    test("a skill shared by Bakery cannot be edited", async ({ page }) => {
      await skillEditorFixture(page, { scope: "global" });
      await page.goto(EDITOR);
      await expect(
        page.getByText("Skills shared by Bakery cannot be changed"),
      ).toBeVisible();
    });

    test("a draft with no files asks for the instructions first", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, { files: [] });
      await page.goto(EDITOR);
      await expect(page.getByText("Start with the instructions")).toBeVisible();
      await expect(page.getByLabel("Instructions file")).toHaveCount(0);
      await still(page, "skill-editor-empty");
      await page.getByRole("button", { name: "Add SKILL.md" }).click();
      await expect.poll(() =>
        calls.some((call) => call.path.endsWith("/draft/files"))
      ).toBe(true);
      expect(calls.find((call) => call.path.endsWith("/draft/files"))!.body)
        .toMatchObject({ path: "SKILL.md", mediaType: "text/markdown" });
    });

    test("Add SKILL.md starts from a template and the status names what is left", async ({ page }) => {
      const { calls } = await skillEditorFixture(page, { files: [] });
      await page.goto(EDITOR);
      await expect(
        page.getByText("Start from a template that explains each part."),
      ).toBeVisible();
      await page.getByRole("button", { name: "Add SKILL.md" }).click();
      const added = () =>
        calls.find((call) => call.path.endsWith("/draft/files"))?.body as
          | { contentBase64?: string }
          | undefined;
      await expect.poll(() => added()?.contentBase64 ?? "").not.toBe("");
      const text = decode(added()!.contentBase64);
      expect(text).toContain("description:\n---");
      for (
        const heading of [
          "Purpose",
          "Inputs",
          "Steps",
          "Done when",
          "When to ask",
        ]
      ) expect(text).toContain("## " + heading + "\n");
      const status = page.getByTestId("skill-editor-problems").getByRole(
        "status",
      );
      await expect(status).toContainText(
        "Fix 1 problem to publish. Next: write a description",
      );
      await still(page, "skill-editor-template");
    });

    test("typing a description in its field writes the front matter and lets the draft publish", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text:
            "---\nname: house-style\ndescription:\n---\n\n## Purpose\nSay what this skill helps an agent do, in one or two sentences.\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      const status = page.getByTestId("skill-editor-problems").getByRole(
        "status",
      );
      if (viewport.phone) {
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await expect(status).toContainText("Fix 1 problem to publish.");
      if (viewport.phone) await openFile(page, "SKILL.md");
      await page.getByRole("textbox", { name: "Description" }).fill(
        "Writes in the house style. Use when drafting copy.",
      );
      await page.getByRole("button", { name: "Show" }).click();
      await expect(page.getByTestId("skill-editor-text")).toContainText(
        "description: Writes in the house style. Use when drafting copy.",
      );
      if (viewport.phone) {
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await expect(status).toContainText(
        "You can publish now. Next: write “Purpose”",
      );
    });

    test("a name that is not valid offers the fixed name in one press", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      await page.getByRole("textbox", { name: "Name" }).fill("House Style");
      await expect(page.getByRole("textbox", { name: "Name" })).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      if (viewport.phone) {
        await page.getByRole("button", { name: "Back to files" }).click();
      }
      await page.getByTestId("skill-editor-problems").getByRole("button", {
        name: "Use house-style",
      }).click();
      if (viewport.phone) await openFile(page, "SKILL.md");
      await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue(
        "house-style",
      );
    });

    test("a description over the limit shows its count in red beside the error", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      await page.getByRole("textbox", { name: "Description" }).fill(
        "d".repeat(1025),
      );
      await expect(page.getByText("1,025 / 1,024")).toBeVisible();
      await expect(
        page.getByTestId("skill-editor-fields").getByRole("alert"),
      ).toHaveText("The description is 1,025 characters. Use 1,024 or fewer.");
      await still(page, "skill-editor-description-over");
    });

    test("front matter that cannot be read hides the fields and says why", async ({ page }) => {
      await skillEditorFixture(page, {
        files: [{
          path: "SKILL.md",
          text: "---\nname: [house\n---\n",
          mediaType: "text/markdown",
        }],
      });
      await page.goto(EDITOR);
      if (viewport.phone) await openFile(page, "SKILL.md");
      await expect(
        page.getByText(
          "Name and description show here again once the front matter below can be read.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Name" })).toHaveCount(0);
    });

    test("a file that is not text offers no editor", async ({ page }) => {
      await skillEditorFixture(page);
      await page.goto(EDITOR);
      await page.getByRole("button", { name: "Open assets/logo.bin" }).click();
      await expect(page.getByText("This file cannot be edited here."))
        .toBeVisible();
      await expect(page.getByTestId("skill-editor-text")).toHaveCount(0);
    });
  });
}

test.describe("New skill", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("asks who it is for and its name, makes the slug from the name, and opens an empty draft", async ({ page }) => {
    const { calls } = await skillEditorFixture(page);
    await page.goto("/library?tab=skills");
    await page.getByRole("button", { name: "New skill" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("radio", { name: "Organization" }))
      .toBeDisabled();
    await expect(dialog.getByRole("radio", { name: "Private" }))
      .toBeChecked();
    await expect(dialog).toContainText(
      "Only people who manage the Library can add organization skills.",
    );
    await dialog.getByRole("button", { name: "Create skill" }).click();
    await expect(dialog).toContainText("Give it a name.");
    await still(page, "skill-new");
    await dialog.getByLabel("Name").fill("Release checklist, v2!");
    await dialog.getByRole("button", { name: "Create skill" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/library/skills/${EDIT.created}/edit$`),
    );
    const created = calls.find((call) => call.path === "/v1/skills");
    expect(created!.body).toEqual({
      slug: "release-checklist-v2",
      name: "Release checklist, v2!",
      scope: "personal",
    });
    await expect(page.getByText("Start with the instructions")).toBeVisible();
  });

  test("an administrator may choose Organization, which is the default", async ({ page }) => {
    const { calls } = await skillEditorFixture(page, { role: "admin" });
    await page.goto("/library?tab=skills");
    await page.getByRole("button", { name: "New skill" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("radio", { name: "Organization" }))
      .toBeChecked();
    await dialog.getByLabel("Name").fill("Support macros");
    await dialog.getByRole("button", { name: "Create skill" }).click();
    await expect(page).toHaveURL(/\/edit$/);
    expect(calls.find((call) => call.path === "/v1/skills")!.body)
      .toMatchObject({
        scope: "organization",
      });
  });

  test("a name that is taken is said under the field and nothing opens", async ({ page }) => {
    await skillEditorFixture(page, { createStatus: 409 });
    await page.goto("/library?tab=skills");
    await page.getByRole("button", { name: "New skill" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("House style");
    await dialog.getByRole("button", { name: "Create skill" }).click();
    await expect(dialog).toContainText(
      "You already have a skill with this name here. Choose another.",
    );
    await expect(page).toHaveURL(/\/library\?tab=skills/);
  });
});

test.describe("a large paste in the skill editor", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("5.2 MB pasted into SKILL.md saves without a size refusal and the page keeps its width", async ({ page }) => {
    test.setTimeout(laneBudgetMs(45_000));
    const { calls } = await skillEditorFixture(page);
    await page.goto(EDITOR);
    await openFile(page, "SKILL.md");
    const box = page.getByRole("textbox", { name: "Text of SKILL.md" });
    await box.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.evaluate((value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      globalThis.document.activeElement?.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    }, ("y".repeat(99) + "\n").repeat(52_429));
    await expect.poll(
      () => calls.filter((call) => call.path.endsWith("/draft/files")).length,
      { timeout: 15_000 },
    ).toBeGreaterThan(0);
    const saved = calls.filter((call) => call.path.endsWith("/draft/files"))
      .at(-1)!;
    expect(Buffer.from(String(saved.body!.contentBase64), "base64").length)
      .toBe(5_242_900);
    await expect(page.getByText(/larger than 10 MB/)).toHaveCount(0);
    await expect(page.getByTestId("skill-editor-preview-cut")).toHaveText(
      "This file is long, so the preview shows only its first 100,000 characters. The whole file is saved.",
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(1440);
    await still(page, "skill-preview-cut", undefined, {
      scrollTo: page.getByTestId("skill-editor-preview-cut"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText("Preview", { exact: true }).click();
    await expect(page.getByTestId("skill-editor-preview-cut")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await still(page, "skill-preview-cut", undefined, {
      scrollTo: page.getByTestId("skill-editor-preview-cut"),
    });
  });
});
