import { expect, test } from "@playwright/test";
import { expectBackSkipsDeadEnd } from "./helpers/dead-end.ts";
import {
  mockAuthenticatedSession,
  mockBootstrappedInstallation,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

// #241. Someone who cannot get in is told the one thing to do next: a visible
// "Forgot password?" that leads to a page which tells the truth, a register
// page that says an invitation is needed, and a rate limit that says when to
// try again. Fixtures-lane spec: no backend behind the dev server.

const AUTH_REQUIRED_PROBLEM = {
  type: "https://bakery.example/problems/auth-required",
  title: "Authentication required",
  status: 401,
  detail: "Authentication is required.",
  code: "AUTH_REQUIRED",
  requestId: "00000000-0000-4000-8000-000000000210",
  traceId: "00000000-0000-4000-8000-000000000211",
  retryable: false,
};

async function anonymous(page: import("@playwright/test").Page) {
  await mockBootstrappedInstallation(page);
  await page.route(
    "**/v1/me*",
    (route) =>
      route.fulfill({
        status: 401,
        headers: { "content-type": "application/problem+json" },
        body: JSON.stringify(AUTH_REQUIRED_PROBLEM),
      }),
  );
}

const EMAIL_FIELD_ERROR = "Enter an email address like name@example.com.";

test("a malformed sign-in email is caught before sending, keeps the password and focuses Email", async ({ page }) => {
  await anonymous(page);
  let sent = 0;
  await page.route("**/api/auth/sign-in/email", (route) => {
    sent += 1;
    return route.abort();
  });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("foo");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(EMAIL_FIELD_ERROR)).toBeVisible();
  await expect(page.getByLabel("Email")).toBeFocused();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "a-long-password-1",
  );
  expect(sent).toBe(0);
});

test("the server's INVALID_EMAIL shows the same field error and keeps the password", async ({ page }) => {
  await anonymous(page);
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "INVALID_EMAIL", message: "Invalid email" }),
    }));
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("a@b.co");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(EMAIL_FIELD_ERROR)).toBeVisible();
  await expect(page.getByLabel("Email")).toBeFocused();
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "a-long-password-1",
  );
  await expect(page.getByTestId("sign-in-failure")).toHaveCount(0);
});

test("a password over the limit names the limit, keeps the password and focuses it", async ({ page }) => {
  await anonymous(page);
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({
      status: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: "PASSWORD_TOO_LONG",
        message: "Password too long",
      }),
    }));
  await page.goto("/sign-in");
  const password = "p".repeat(129);
  await page.getByLabel("Email").fill("a@b.co");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByText("Use 128 characters or fewer."),
  )
    .toBeVisible();
  await expect(page.getByTestId("sign-in-failure")).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    password,
  );
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await still(page, "sign-in-password-too-long");
  await page.getByLabel("Password", { exact: true }).fill("p".repeat(20));
  await expect(page.getByText("Use 128 characters or fewer.")).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).not
    .toHaveAttribute("aria-invalid", "true");
});

test("a wrong password on re-authentication is a field error under Password, not a banner", async ({ page }) => {
  await page.goto("/__fixtures__/auth/reauth-invalid");
  await expect(page.getByText("We couldn’t verify that password."))
    .toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(page.getByText("We couldn’t complete that request."))
    .toHaveCount(0);
  await still(page, "reauth-password-error");
});

test("a wrong re-authentication password is cleared and refused under Password", async ({ page }) => {
  await mockAuthenticatedSession(page);
  await page.route(
    "**/api/auth/bakery/reauthenticate",
    (route) =>
      route.fulfill({
        status: 400,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "INVALID_PASSWORD",
          message: "Invalid password",
        }),
      }),
  );
  await page.goto("/account/reauthenticate");
  const password = page.getByLabel("Password", { exact: true });
  await password.fill("wrong-password-0");
  await page.getByRole("button", { name: "Confirm identity" }).click();
  await expect(page.getByText("We couldn’t verify that password."))
    .toBeVisible();
  await expect(password).toHaveValue("");
  await expect(password).toBeFocused();
});

test("an empty sign-in email says to enter it, focuses Email and sends nothing", async ({ page }) => {
  await anonymous(page);
  let sent = 0;
  await page.route("**/api/auth/sign-in/email", (route) => {
    sent += 1;
    return route.abort();
  });
  await page.goto("/sign-in");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Enter your email address.")).toBeVisible();
  await expect(page.getByText("Validation failed")).toHaveCount(0);
  await expect(page.getByLabel("Email")).toBeFocused();
  expect(sent).toBe(0);
});

test("an empty sign-in password says to enter it, focuses Password and sends nothing", async ({ page }) => {
  await anonymous(page);
  let sent = 0;
  await page.route("**/api/auth/sign-in/email", (route) => {
    sent += 1;
    return route.abort();
  });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("a@b.co");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Enter your password.")).toBeVisible();
  await expect(page.getByText("Validation failed")).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  expect(sent).toBe(0);
});

test("the email error clears as soon as Email is edited", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("foo");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(EMAIL_FIELD_ERROR)).toBeVisible();
  await page.getByLabel("Email").fill("foo@");
  await expect(page.getByText(EMAIL_FIELD_ERROR)).toHaveCount(0);
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "a-long-password-1",
  );
});

test("sign-in offers Forgot password?, and it leads to a page that says what can be done", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  const forgot = page.getByRole("link", { name: "Forgot password?" });
  await expect(forgot).toBeVisible();
  await forgot.click();
  await expect(page).toHaveURL(/\/sign-in\/forgot-password$/);
  await expect(page.getByRole("heading", { name: "Forgot your password?" }))
    .toBeVisible();
  await expect(
    page.getByText("Ask the person who runs your Bakery server to reset it"),
  ).toBeVisible();
  // It never offers a form that would do nothing.
  await expect(page.locator("main form")).toHaveCount(0);
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("Forgot password? follows the password field in tab order", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  await page.getByLabel("Email").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Forgot password?" }))
    .toBeFocused();
});

test("sign-in says that accounts start from an invitation, and how to get one", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  await expect(
    page.getByText("No account? Bakery accounts start from an invitation."),
  ).toBeVisible();
  await page.getByRole("link", { name: "How to get one" }).click();
  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByRole("heading", { name: "You need an invitation" }))
    .toBeVisible();
  await expect(
    page.getByText("Ask an administrator of your organization to invite your"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to sign in" }))
    .toBeVisible();
});

test("an unknown invitation says so, and Back to sign in replaces it in history", async ({ page }) => {
  await anonymous(page);
  await page.route(
    (url) => url.pathname.includes("/invitations/"),
    (route) =>
      route.fulfill({
        status: 404,
        headers: { "content-type": "application/problem+json" },
        body: JSON.stringify({
          type: "https://bakery.example/problems/resource-not-found",
          title: "Not found",
          status: 404,
          detail: "Not found.",
          code: "RESOURCE_NOT_FOUND",
          requestId: "00000000-0000-4000-8000-000000000212",
          traceId: "00000000-0000-4000-8000-000000000213",
          retryable: false,
        }),
      }),
  );
  await page.goto("/sign-in");
  await page.goto("/sign-in?invitation=00000000-0000-4000-8000-000000000214");
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expectBackSkipsDeadEnd(page, /invitation=/);
});

test("an unknown invitation link says so, and Back to sign in replaces it in history", async ({ page }) => {
  await anonymous(page);
  await page.route(
    (url) =>
      url.pathname.startsWith("/v1/") &&
      url.pathname.includes("/invitations/"),
    (route) =>
      route.fulfill({
        status: 404,
        headers: { "content-type": "application/problem+json" },
        body: JSON.stringify({
          type: "https://bakery.example/problems/resource-not-found",
          title: "Not found",
          status: 404,
          detail: "Not found.",
          code: "RESOURCE_NOT_FOUND",
          requestId: "00000000-0000-4000-8000-000000000212",
          traceId: "00000000-0000-4000-8000-000000000213",
          retryable: false,
        }),
      }),
  );
  await page.goto("/sign-in");
  await page.goto("/invitations/00000000-0000-4000-8000-000000000215");
  await page.getByRole("button", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expectBackSkipsDeadEnd(page, /\/invitations\//);
});

// One test per state: a slow first load fails one named case, not a loop of five.
for (
  const [state, message] of [
    ["invalid", "That email and password do not match. Try again."],
    ["rate-limited", "Too many tries. Try again in 3 minutes."],
    [
      "blocked",
      "This account is locked for now. Try again later, or ask an administrator of your organization.",
    ],
    ["offline", "You are offline. Reconnect, then sign in."],
    ["unavailable", "Bakery could not be reached. Try again."],
  ] as const
) {
  test(`a failed sign-in (${state}) says one plain thing under the form`, async ({ page }) => {
    await page.goto(`/__fixtures__/auth/login-${state}`);
    await expect(page.getByTestId("sign-in-failure")).toHaveText(message);
    // The form stays; there is no separate pause screen.
    await expect(page.getByLabel("Email")).toBeVisible();
  });
}

test("the theme switch sits at the top end of the form panel, away from the form", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/__fixtures__/auth/login-github-disabled");
  const toggle = page.getByRole("button", { name: /theme/i }).first();
  const pane = page.locator(".ui-auth-entry__form-pane");
  await expect(toggle).toBeVisible();
  const [toggleBox, paneBox] = await Promise.all([
    toggle.boundingBox(),
    pane.boundingBox(),
  ]);
  expect(toggleBox).not.toBeNull();
  expect(paneBox).not.toBeNull();
  expect(toggleBox!.y - paneBox!.y).toBeLessThan(80);
  expect(paneBox!.x + paneBox!.width - (toggleBox!.x + toggleBox!.width))
    .toBeLessThan(80);
});

test("change password asks for the new password twice and says the rule before typing", async ({ page }) => {
  await page.goto("/__fixtures__/auth/password-default");
  await expect(page.getByText("Use 8 to 128 characters.")).toBeVisible();
  await page.getByLabel("Current password").fill("old-password");
  await page.getByLabel("New password", { exact: true }).fill(
    "a-long-enough-password",
  );
  await page.getByLabel("Confirm new password").fill("a-different-password");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("The two passwords do not match.")).toBeVisible();
  await expect(page.getByLabel("Confirm new password")).toBeFocused();
});
