import { expect, test } from "@playwright/test";
import { still } from "./helpers/stills.ts";

// #241 evidence: the sign-in family and the account rows it touches, as
// stills. A still is written only when BAKERY_EVIDENCE_DIR is set.

const STATES = [
  ["sign-in", "login-github-disabled", "sign-in"],
  ["sign-in-wrong-password", "login-invalid", "sign-in-failure"],
  ["sign-in-too-many-tries", "login-rate-limited", "sign-in-failure"],
  ["forgot-password", "forgot-default", "forgot-password"],
  ["invitation-needed", "join-default", "join"],
  ["new-accounts-paused", "join-disabled", "registration-paused"],
  ["change-password", "password-default", "change-password"],
  ["account-and-security", "security-hub-default", "security-hub"],
  ["passkeys-empty", "passkeys-default", "passkeys-none"],
  ["connected-clients", "clients-default", "connected-clients"],
  ["connected-clients-empty", "clients-empty", "security-empty"],
  ["profile", "profile-default", "profile-settings"],
  ["access-levels", "your-access-default", "access-settings"],
  ["access-levels-no-access", "your-access-no-access", "access-no-grant"],
] as const;

for (const [name, specimen, marker] of STATES) {
  test(`still: ${name}`, async ({ page }) => {
    await page.goto(`/__fixtures__/auth/${specimen}`);
    await expect(page.getByTestId(marker).first()).toBeVisible();
    await still(page, name);
  });
}

const CARD_STATES = [
  ["auth-card-sign-in", "login-default"],
  ["auth-card-sign-in-passkey-failed", "login-passkey-failed"],
  ["auth-card-sign-in-wrong-password", "login-invalid"],
  ["auth-card-sign-in-offline", "login-offline"],
  ["auth-card-sign-in-no-passkey", "login-no-passkey"],
  ["auth-card-sign-in-working", "login-loading"],
  ["auth-card-sign-in-expired", "expired-default"],
  ["auth-card-register", "register-default"],
  ["auth-card-register-error", "register-invalid"],
  ["auth-card-forgot-password", "forgot-default"],
  ["auth-card-two-factor", "totp-challenge-default"],
  ["auth-card-recovery-code", "backup-challenge-default"],
  ["auth-card-sign-out", "signout-default"],
  ["auth-card-invitation", "invite-default"],
  ["auth-card-invitation-sign-in", "invite-login-default"],
  ["auth-card-invitation-accepted", "invite-accepted"],
  ["auth-card-invitation-revoked", "invite-revoked"],
  ["auth-card-join", "join-default"],
  ["auth-card-organizations", "organizations-default"],
  ["auth-card-consent", "consent-default"],
  ["auth-card-reauth", "reauth-default"],
  ["auth-card-reauth-wrong-password", "reauth-invalid"],
  ["auth-card-reauth-no-access", "reauth-forbidden"],
  ["auth-card-reauth-conflict", "reauth-conflict"],
  ["auth-card-session-signed-out", "refusal-auth-required"],
  ["auth-card-session-second-step", "refusal-factor-required"],
  ["auth-card-setup-loading", "setup-loading"],
  ["auth-card-setup", "setup-default"],
  ["auth-card-setup-ready", "setup-ready"],
  ["auth-card-setup-unavailable", "setup-unavailable"],
] as const;

for (const [name, specimen] of CARD_STATES) {
  test(`still: ${name}`, async ({ page }) => {
    const phone = (page.viewportSize()?.width ?? 0) <= 743;
    if (!phone) await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/__fixtures__/auth/${specimen}`);
    const frame = page.locator('[data-slot="auth-frame"]');
    await expect(
      frame.getByRole("heading").or(frame.getByRole("status")).first(),
    ).toBeVisible({ timeout: 15_000 });
    await still(page, name);
  });
}
