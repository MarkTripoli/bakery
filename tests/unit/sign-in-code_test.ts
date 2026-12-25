import { test } from "node:test";
import {
  generateSignInKeyPair,
  isSignInCodeEnvelope,
  openSignInCode,
  sealSignInCode,
  SIGN_IN_CODE_MAX_LENGTH,
  type SignInCodeBinding,
  type SignInCodeDirection,
  type SignInCodeEnvelope,
} from "../../packages/contracts/src/sign-in-code.ts";
import { assert, assertEquals, assertRejects } from "../helpers/assert.ts";

const BINDING: SignInCodeBinding = {
  authAttemptId: "11111111-1111-4111-8111-111111111111",
  workerHostId: "22222222-2222-4222-8222-222222222222",
  personId: "33333333-3333-4333-8333-333333333333",
};
const DIRECTIONS: SignInCodeDirection[] = ["to_machine", "to_browser"];

function changed(value: string): string {
  return `${value.startsWith("A") ? "C" : "A"}${value.slice(1)}`;
}

test("a sign-in code opens only with the same key, ids and direction", async () => {
  for (const direction of DIRECTIONS) {
    const recipient = await generateSignInKeyPair();
    const stranger = await generateSignInKeyPair();
    const code = `made-up ${direction} #code_1234`;
    const envelope = await sealSignInCode(
      direction,
      BINDING,
      recipient.publicKey,
      code,
    );
    assert(isSignInCodeEnvelope(envelope));
    assert(!JSON.stringify(envelope).includes(code));
    assertEquals(
      await openSignInCode(direction, BINDING, recipient.privateKey, envelope),
      code,
    );
    const otherDirection = direction === "to_machine"
      ? "to_browser"
      : "to_machine";
    const refused: [SignInCodeDirection, SignInCodeBinding, CryptoKey][] = [
      [otherDirection, BINDING, recipient.privateKey],
      [direction, BINDING, stranger.privateKey],
      [
        direction,
        { ...BINDING, authAttemptId: crypto.randomUUID() },
        recipient.privateKey,
      ],
      [
        direction,
        { ...BINDING, workerHostId: crypto.randomUUID() },
        recipient.privateKey,
      ],
      [
        direction,
        { ...BINDING, personId: crypto.randomUUID() },
        recipient.privateKey,
      ],
    ];
    for (const [asDirection, asBinding, key] of refused) {
      await assertRejects(() =>
        openSignInCode(asDirection, asBinding, key, envelope)
      );
    }
    const tampered: SignInCodeEnvelope[] = [
      { ...envelope, iv: changed(envelope.iv) },
      { ...envelope, sealed: changed(envelope.sealed) },
      { ...envelope, ephemeralPublicKey: stranger.publicKey },
    ];
    for (const other of tampered) {
      await assertRejects(() =>
        openSignInCode(direction, BINDING, recipient.privateKey, other)
      );
    }
  }
});

test("control characters and oversized codes are never sealed", async () => {
  const recipient = await generateSignInKeyPair();
  const refused = [
    "",
    "line\nbreak",
    "interrupt\u0003",
    "escape\u001b[2J",
    "x".repeat(SIGN_IN_CODE_MAX_LENGTH + 1),
  ];
  for (const code of refused) {
    await assertRejects(() =>
      sealSignInCode("to_machine", BINDING, recipient.publicKey, code)
    );
  }
  const longest = await sealSignInCode(
    "to_machine",
    BINDING,
    recipient.publicKey,
    "x".repeat(SIGN_IN_CODE_MAX_LENGTH),
  );
  assert(isSignInCodeEnvelope(longest));
  assert(!isSignInCodeEnvelope({ ...longest, code: "readable" }));
});
