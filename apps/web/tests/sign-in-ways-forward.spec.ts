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

const REFUSED_ORIGIN = { code: "INVALID_ORIGIN", message: "Invalid origin" };

async function submitSignIn(page: import("@playwright/test").Page) {
  await page.getByLabel("Email").fill("a@b.co");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function refuseSignIn(page: import("@playwright/test").Page) {
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({
      status: 403,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(REFUSED_ORIGIN),
    }));
}

test("a refused address names the address that accepts sign-in and links to it on the same path", async ({ page }) => {
  await anonymous(page);
  await refuseSignIn(page);
  await page.route(
    "**/v1/installation/public-address",
    (route) =>
      route.fulfill({
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: "https://bakery.example.test" }),
      }),
  );
  await page.goto("/sign-in");
  await submitSignIn(page);
  const failure = page.getByTestId("sign-in-failure");
  await expect(failure).toHaveText(
    "Bakery only accepts sign-in at https://bakery.example.test. Open https://bakery.example.test and sign in there.",
  );
  const links = failure.getByRole("link", {
    name: "https://bakery.example.test",
  });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveAttribute(
    "href",
    "https://bakery.example.test/sign-in",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
    "a-long-password-1",
  );
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("a refused address says to use the address from the admin when the public address cannot be read", async ({ page }) => {
  await anonymous(page);
  await refuseSignIn(page);
  await page.route(
    "**/v1/installation/public-address",
    (route) =>
      route.fulfill({
        status: 500,
        headers: { "content-type": "application/problem+json" },
        body: JSON.stringify({ code: "INTERNAL", status: 500 }),
      }),
  );
  await page.goto("/sign-in");
  await submitSignIn(page);
  await expect(page.getByTestId("sign-in-failure")).toHaveText(
    "Bakery does not accept sign-in at this address. Open the address your admin gave you, then sign in there.",
  );
  await expect(page.getByLabel("Email")).toBeVisible();
});

for (
  const [name, answer, message] of [
    [
      "an unknown server failure",
      "unknown",
      "Bakery could not sign you in just now. Try again in a moment. If it keeps happening, ask your admin.",
    ],
    [
      "no answer from the server",
      "network",
      "Bakery could not be reached. Try again.",
    ],
  ] as const
) {
  test(`${name} on sign-in keeps a plain message under the form`, async ({ page }) => {
    await anonymous(page);
    await page.route(
      "**/api/auth/sign-in/email",
      (route) =>
        answer === "network"
          ? route.abort("connectionrefused")
          : route.fulfill({
            status: 502,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              code: "SOMETHING_UNMAPPED",
              message: "Bad gateway",
            }),
          }),
    );
    await page.goto("/sign-in");
    let sessionReads = 0;
    await page.route("**/v1/me*", (route) => {
      sessionReads += 1;
      return route.fallback();
    });
    await submitSignIn(page);
    await expect.poll(() => sessionReads).toBeGreaterThan(0);
    await expect(page.getByTestId("sign-in-failure")).toHaveText(message);
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
}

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

test("Forgot password? follows Sign in in tab order", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  await page.getByLabel("Email").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("sign-in-submit")).toBeFocused();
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
    [
      "unavailable",
      "Bakery could not sign you in just now. Try again in a moment. If it keeps happening, ask your admin.",
    ],
  ] as const
) {
  test(`a failed sign-in (${state}) says one plain thing under the form`, async ({ page }) => {
    await page.goto(`/__fixtures__/auth/login-${state}`);
    await expect(page.getByTestId("sign-in-failure")).toHaveText(message);
    // The form stays; there is no separate pause screen.
    await expect(page.getByLabel("Email")).toBeVisible();
  });
}

test("the theme switch sits at the end of the header row, away from the form", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/__fixtures__/auth/login-github-disabled");
  const toggle = page.getByRole("button", { name: /theme/i }).first();
  const pane = page.locator('[data-slot="auth-header"]');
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

test("the passkey button comes first, above the divider and the password form", async ({ page }) => {
  await anonymous(page);
  await page.goto("/sign-in");
  const passkey = page.getByTestId("sign-in-passkey");
  const divider = page.getByTestId("sign-in-password-divider");
  const email = page.getByLabel("Email");
  await expect(passkey).toHaveText("Sign in with a passkey");
  await expect(divider).toHaveAccessibleName("or with your password");
  const [passkeyBox, dividerBox, emailBox] = await Promise.all([
    passkey.boundingBox(),
    divider.boundingBox(),
    email.boundingBox(),
  ]);
  expect(passkeyBox).not.toBeNull();
  expect(dividerBox).not.toBeNull();
  expect(emailBox).not.toBeNull();
  expect(passkeyBox!.y + passkeyBox!.height).toBeLessThanOrEqual(dividerBox!.y);
  expect(dividerBox!.y + dividerBox!.height).toBeLessThanOrEqual(emailBox!.y);
  const firstButton = page.locator("main button").first();
  await expect(firstButton).toHaveAttribute("data-testid", "sign-in-passkey");
});

test("a passkey sign-in the server cannot start says so above the passkey button", async ({ page }) => {
  await anonymous(page);
  await page.route("**/api/auth/passkey/generate-authenticate-options", (
    route,
  ) =>
    route.fulfill({
      status: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "INTERNAL_SERVER_ERROR" }),
    }));
  await page.goto("/sign-in");
  await page.getByTestId("sign-in-passkey").click();
  const notice = page.getByTestId("sign-in-passkey-failure");
  await expect(notice).toHaveText(
    "That passkey didn’t sign you in. Try again or use your password.",
  );
  await expect(page.getByTestId("sign-in-failure")).toHaveCount(0);
  const [noticeBox, buttonBox] = await Promise.all([
    notice.boundingBox(),
    page.getByTestId("sign-in-passkey").boundingBox(),
  ]);
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(buttonBox!.y);
  await expect(page.getByLabel("Email")).toBeVisible();
});

test("a browser without WebAuthn shows no passkey button and no divider", async ({ page }) => {
  await anonymous(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "credentials", { value: undefined });
  });
  await page.goto("/sign-in");
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByTestId("sign-in-passkey")).toHaveCount(0);
  await expect(page.getByTestId("sign-in-password-divider")).toHaveCount(0);
});

test("offline disables both sign-in buttons and says why", async ({ page }) => {
  await page.goto("/__fixtures__/auth/login-offline");
  await expect(page.getByTestId("sign-in-failure")).toHaveText(
    "You are offline. Reconnect, then sign in.",
  );
  await expect(page.getByTestId("sign-in-passkey")).toBeDisabled();
  await expect(page.getByTestId("sign-in-submit")).toBeDisabled();
});

for (
  const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]
) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the invitation names organization, role and email once each at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/__fixtures__/auth/invite-default");
    const column = page.locator(".ui-auth-entry__column");
    await expect(column.getByRole("heading", { level: 1 })).toHaveText(
      "Join Northstar",
    );
    await expect(
      column.getByText(
        "Jordan Lee invited alex@example.com as a Developer. Developers start and run tasks.",
      ),
    ).toBeVisible();
    const text = await column.innerText();
    expect(text.split("Northstar").length - 1).toBe(1);
    expect(text.match(/\bDeveloper\b/g)?.length).toBe(1);
    expect(text.split("alex@example.com").length - 1).toBe(1);
    await expect(page.locator(".ui-auth-entry__context")).toHaveCount(0);
    await expect(page.getByTestId("invitation-create-account"))
      .toBeInViewport({ ratio: 1 });
  });

  test(`register for an invitation keeps its primary button in view at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/__fixtures__/auth/register-default");
    const column = page.locator(".ui-auth-entry__column");
    await expect(column.getByRole("heading", { level: 1 })).toHaveText(
      "Join Northstar",
    );
    const text = await column.innerText();
    expect(text.split("Northstar").length - 1).toBe(1);
    expect(text.split("alex@example.com").length - 1).toBe(1);
    await expect(page.getByTestId("register-submit"))
      .toBeInViewport({ ratio: 1 });
  });
}

test("the mark and name sit centred above the card at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/__fixtures__/auth/login-default");
  const brand = await page.locator('[data-slot="auth-brand"]').boundingBox();
  const card = await page.locator('[data-slot="auth-frame"] [data-slot="card"]')
    .boundingBox();
  expect(brand).not.toBeNull();
  expect(card).not.toBeNull();
  expect(card!.x).toBe(16);
  expect(card!.width).toBe(358);
  expect(brand!.y + brand!.height).toBeLessThanOrEqual(card!.y);
  expect(
    Math.abs(brand!.x + brand!.width / 2 - (card!.x + card!.width / 2)),
  ).toBeLessThanOrEqual(1);
});

for (
  const [state, present, absent] of [
    ["setup-ready", ["Continue to sign in"], ["Back to sign in"]],
    ["setup-default", ["Back to sign in"], ["Continue to sign in"]],
    ["setup-unavailable", ["Try again", "Back to sign in"], [
      "Continue to sign in",
    ]],
  ] as const
) {
  test(`the ${state} screen offers ${present.join(" and ")} and not ${absent.join(" or ")}`, async ({ page }) => {
    await page.goto(`/__fixtures__/auth/${state}`);
    await expect(page.getByRole("heading").first()).toBeVisible();
    for (const name of present) {
      await expect(
        page.getByRole("button", { name, exact: true }).or(
          page.getByRole("link", { name, exact: true }),
        ),
      ).toBeVisible();
    }
    for (const name of absent) {
      await expect(
        page.getByRole("button", { name, exact: true }).or(
          page.getByRole("link", { name, exact: true }),
        ),
      ).toHaveCount(0);
    }
  });
}
