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
    ]
  ) {
    await page.route(
      pattern,
      (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
    );
  }
  await page.route(
    "**/v1/tasks/*/target",
    (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "RESOURCE_NOT_FOUND",
          status: 404,
          code: "RESOURCE_NOT_FOUND",
          detail: "This task changes no file.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      }),
  );
}
