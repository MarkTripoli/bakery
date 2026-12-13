import type { JSX } from "react";
import { REGISTER_PATH } from "../../app/auth-required.tsx";
import {
  SignInScreen,
  type SignInScreenProps,
} from "../../screens/SignInScreen.tsx";

function specimen(
  overrides: Partial<SignInScreenProps>,
): () => JSX.Element {
  return function Specimen() {
    return (
      <SignInScreen
        email=""
        onBackToSignIn={() => {}}
        onEmailChange={() => {}}
        onPasskeySignIn={() => {}}
        onPasswordChange={() => {}}
        onRetry={() => {}}
        onSignInAgain={() => {}}
        onSubmit={() => {}}
        onUseDifferentAccount={() => {}}
        password=""
        registerHref={REGISTER_PATH}
        state="form"
        variant="brand"
        {...overrides}
      />
    );
  };
}

export const loginSpecimens: Readonly<Record<string, () => JSX.Element>> = {
  default: specimen({}),
  "github-disabled": specimen({}),
  "passkey-pending": specimen({ passkeyPending: true }),
  "passkey-failed": specimen({ passkeyFailure: "auth.signIn.passkeyFailed" }),
  "no-passkey": specimen({ onPasskeySignIn: undefined }),
  // The artboard marks only the notice: `auth.js` L151 builds `invalid`'s
  // fields with no `error` option, so they keep the default border. The
  // presenter's `aria-invalid` path belongs to empty-field validation, which
  // Paper does not draw.
  invalid: specimen({ failure: "auth.signIn.genericFailure" }),
  loading: specimen({ pending: true }),
  "rate-limited": specimen({
    failure: "auth.signIn.rateLimited",
    failureParams: { wait: "3 minutes" },
  }),
  blocked: specimen({ failure: "auth.signIn.locked" }),
  offline: specimen({
    failure: "auth.signIn.offlineNotice",
    failureTone: "warning",
    offline: true,
  }),
  unavailable: specimen({
    failure: "auth.signIn.tryAgainLater",
    failureTone: "warning",
  }),
};
