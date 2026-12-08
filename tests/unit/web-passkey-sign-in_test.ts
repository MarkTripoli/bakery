import { assertEquals } from "@std/assert";
import {
  AuthProviderError,
  type SignInResult,
} from "../../packages/contracts/src/auth-provider-client.ts";
import {
  type PasskeySignInAuth,
  signInWithPasskey,
} from "../../apps/web/src/app/passkey-sign-in.ts";
import {
  type getPasskeyAssertion,
  WebAuthnCeremonyError,
} from "../../apps/web/src/app/webauthn.ts";

function fakeAuth(result: SignInResult | Error) {
  const calls: string[] = [];
  const verified: Record<string, unknown>[] = [];
  const auth: PasskeySignInAuth = {
    passkey: {
      generateAuthenticateOptions: () => {
        calls.push("generateAuthenticateOptions");
        return Promise.resolve({ challenge: "AQID" });
      },
      verifyAuthentication: (input) => {
        calls.push("verifyAuthentication");
        verified.push(input.response);
        return result instanceof Error
          ? Promise.reject(result)
          : Promise.resolve(result);
      },
    },
  };
  return { auth, calls, verified };
}

const ASSERTION = { id: "cred-1", type: "public-key" };

const assertionOk: typeof getPasskeyAssertion = (options) => {
  assertEquals(options.challenge, "AQID");
  return Promise.resolve(ASSERTION);
};

function assertionFails(error: unknown): typeof getPasskeyAssertion {
  return () => Promise.reject(error);
}

Deno.test("a passkey sign-in posts the assertion and reports signed-in", async () => {
  const { auth, calls, verified } = fakeAuth({ kind: "signed-in" });
  const outcome = await signInWithPasskey({ auth, getAssertion: assertionOk });
  assertEquals(outcome, { kind: "signed-in" });
  assertEquals(calls, ["generateAuthenticateOptions", "verifyAuthentication"]);
  assertEquals(verified, [ASSERTION]);
});

Deno.test("a passkey sign-in for a two-factor account hands off to the challenge", async () => {
  const { auth } = fakeAuth({ kind: "two-factor-required" });
  const outcome = await signInWithPasskey({ auth, getAssertion: assertionOk });
  assertEquals(outcome, { kind: "two-factor-required" });
});

Deno.test("a dismissed passkey prompt is canceled and never verifies", async () => {
  const { auth, calls } = fakeAuth({ kind: "signed-in" });
  const outcome = await signInWithPasskey({
    auth,
    getAssertion: assertionFails(new WebAuthnCeremonyError("canceled")),
  });
  assertEquals(outcome, { kind: "failed", reason: "canceled" });
  assertEquals(calls, ["generateAuthenticateOptions"]);
});

Deno.test("an aborted passkey sign-in reads as canceled", async () => {
  const { auth } = fakeAuth({ kind: "signed-in" });
  const controller = new AbortController();
  controller.abort();
  const outcome = await signInWithPasskey(
    { auth, getAssertion: assertionFails(new Error("boom")) },
    controller.signal,
  );
  assertEquals(outcome, { kind: "failed", reason: "canceled" });
});

Deno.test("a browser without passkeys reports unsupported", async () => {
  const { auth } = fakeAuth({ kind: "signed-in" });
  const outcome = await signInWithPasskey({
    auth,
    getAssertion: assertionFails(new WebAuthnCeremonyError("unsupported")),
  });
  assertEquals(outcome, { kind: "failed", reason: "unsupported" });
});

Deno.test("a rejected assertion reports failed", async () => {
  const { auth } = fakeAuth(
    new AuthProviderError("INVALID_CREDENTIALS", {
      status: 401,
      requestId: "req-1",
      retryAfterSeconds: null,
    }),
  );
  const outcome = await signInWithPasskey({ auth, getAssertion: assertionOk });
  assertEquals(outcome, { kind: "failed", reason: "failed" });
});
