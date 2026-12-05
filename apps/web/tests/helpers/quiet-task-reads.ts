import type { Page } from "@playwright/test";

export async function quietTaskReads(page: Page) {
  for (
    const pattern of [
      "**/v1/runs/*/checks*",
      "**/v1/runs/*/reviews*",
      "**/v1/runs/*/delivery-decisions*",
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      "**/v1/merge-entries?*",
      "**/v1/approvals?*",
      "**/v1/questions?*",
      "**/v1/plan-revisions?*",
      "**/v1/conversations/*/messages*",
      "**/v1/conversations/*/turns*",
      "**/v1/conversations/*/participants*",
      "**/v1/conversations/*/workflow-definition-proposals*",
      "**/v1/tasks/*/runs*",
    ]
  ) {
    await page.route(
      pattern,
      (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
    );
  }
  await page.route(
    "**/v1/runs/*/requests/mine*",
    (route) => route.fulfill({ json: { requests: [] } }),
  );
}
