import type {
  AuthProviderClient,
  SignInResult,
} from "@bakery/contracts/auth-provider-client";
import {
  classifyWebAuthnError,
  getPasskeyAssertion,
  type RequestOptionsJson,
  type WebAuthnFailureKind,
} from "./webauthn.ts";

export type PasskeySignInAuth = {
  readonly passkey: Pick<
    AuthProviderClient["passkey"],
    "generateAuthenticateOptions" | "verifyAuthentication"
  >;
};

export type PasskeySignInDeps = {
  readonly auth: PasskeySignInAuth;
  readonly getAssertion?: typeof getPasskeyAssertion;
};

export type PasskeySignInOutcome =
  | SignInResult
  | { readonly kind: "failed"; readonly reason: WebAuthnFailureKind };

export async function signInWithPasskey(
  deps: PasskeySignInDeps,
  signal?: AbortSignal,
): Promise<PasskeySignInOutcome> {
  const assert = deps.getAssertion ?? getPasskeyAssertion;
  try {
    const options = await deps.auth.passkey.generateAuthenticateOptions(
      signal,
    );
    const response = await assert(
      options as RequestOptionsJson,
      undefined,
      signal,
    );
    return await deps.auth.passkey.verifyAuthentication({ response }, signal);
  } catch (error) {
    return {
      kind: "failed",
      reason: signal?.aborted ? "canceled" : classifyWebAuthnError(error),
    };
  }
}
