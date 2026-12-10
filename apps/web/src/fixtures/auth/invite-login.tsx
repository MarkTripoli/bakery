import type { JSX } from "react";
import { REGISTER_PATH } from "../../app/auth-required.tsx";
import { useInvitationSignInProps } from "../../screens/invitation-sign-in.tsx";
import {
  SignInScreen,
  type SignInScreenProps,
} from "../../screens/SignInScreen.tsx";

function specimen(
  overrides: Partial<SignInScreenProps>,
): () => JSX.Element {
  return function Specimen() {
    const invitation = useInvitationSignInProps({
      invitation: {
        inviterDisplayName: "Jordan Lee",
        organizationName: "Northstar",
        role: "developer",
      },
      registerHref: REGISTER_PATH,
    });
    return (
      <SignInScreen
        {...invitation}
        email="alex@example.com"
        onBackToSignIn={() => {}}
        onEmailChange={() => {}}
        onPasswordChange={() => {}}
        onRetry={() => {}}
        onSignInAgain={() => {}}
        onSubmit={() => {}}
        onUseDifferentAccount={() => {}}
        password=""
        registerHref={REGISTER_PATH}
        state="form"
        {...overrides}
      />
    );
  };
}

export const inviteLoginSpecimens: Readonly<
  Record<string, () => JSX.Element>
> = {
  default: specimen({}),
  // `auth.js` L160 builds `invalid`'s fields with no `error` option, so they
  // keep the default border: only the notice marks the failure.
  invalid: specimen({ failure: "auth.signIn.genericFailure" }),
  loading: specimen({ pending: true }),
};
