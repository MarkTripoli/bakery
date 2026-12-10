import type { JSX } from "react";
import { SIGN_IN_PATH } from "../../app/auth-required.tsx";
import {
  RegisterScreen,
  type RegisterScreenProps,
} from "../../screens/RegisterScreen.tsx";

function specimen(
  overrides: Partial<RegisterScreenProps>,
): () => JSX.Element {
  return function Specimen() {
    return (
      <RegisterScreen
        email="alex@example.com"
        invitation={{
          inviterDisplayName: "Jordan Lee",
          organizationName: "Northstar",
          role: "developer",
        }}
        name=""
        onNameChange={() => {}}
        onPasswordChange={() => {}}
        onSignIn={() => {}}
        onSubmit={() => {}}
        password=""
        signInHref={SIGN_IN_PATH}
        {...overrides}
      />
    );
  };
}

export const registerSpecimens: Readonly<Record<string, () => JSX.Element>> = {
  default: specimen({}),
  invalid: specimen({
    failure: "auth.register.invalidNotice",
    passwordError: "auth.register.passwordPolicyError",
  }),
  existing: specimen({ notice: "auth.signUp.accountExists" }),
  loading: specimen({ pending: true }),
};
