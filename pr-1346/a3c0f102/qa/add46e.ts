
test("QA discard after a failed save", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const seen = await settingsFixture(page, { save: "failed" });
  await openSettings(page);
  const choice = page.getByTestId("issue-settings-workflow").getByLabel("Workflow");
  const notice = page.getByRole("alert").filter({ hasText: "Settings weren't saved. Try again." });
  await choice.selectOption("fixed-coding-reviewed");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(notice).toBeVisible();
  await page.getByRole("button", { name: /Discard/ }).click();
  await expect(notice).toHaveCount(0);
  await choice.selectOption("fixed-coding-reviewed");
  await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
  await page.waitForTimeout(500);
  console.log("QAR discard " + JSON.stringify({ patchesSent: seen.patches.length, noticeAfterNewEdit: await notice.count() }));
  await page.addStyleTag({ content: ".ui-draft-bar { position: static !important; }" });
  await page.screenshot({ path: process.env.BAKERY_EVIDENCE_DIR + "/discard-then-edit-desktop.png", fullPage: true });
});
