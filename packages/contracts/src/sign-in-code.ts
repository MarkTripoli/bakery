export type SignInCodeDirection = "to_machine" | "to_browser";

export type SignInCodeBinding = Readonly<{
  authAttemptId: string;
  workerHostId: string;
  personId: string;
}>;

export type SignInCodeEnvelope = Readonly<{
  ephemeralPublicKey: string;
  iv: string;
  sealed: string;
}>;

export type SignInKeyPair = Readonly<{
  publicKey: string;
  privateKey: CryptoKey;
}>;

export const SIGN_IN_CODE_MAX_LENGTH = 512;
export const SIGN_IN_PUBLIC_KEY_LENGTH = 87;

const VERSION_LABEL = "bakery/sign-in-code/v1";
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const IV_BYTES = 12;
const PUBLIC_KEY_PATTERN = /^B[A-Za-z0-9_-]{86}$/;
const IV_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const SEALED_PATTERN = /^[A-Za-z0-9_-]{23,704}$/;
const CODE_PATTERN = /^[\x20-\x7e]+$/;
const ENVELOPE_FIELDS = ["ephemeralPublicKey", "iv", "sealed"];

export function isSignInCode(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= SIGN_IN_CODE_MAX_LENGTH && CODE_PATTERN.test(value);
}

export function isSignInPublicKey(value: unknown): value is string {
  return typeof value === "string" && PUBLIC_KEY_PATTERN.test(value);
}

export function isSignInCodeEnvelope(
  value: unknown,
): value is SignInCodeEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  return Object.keys(envelope).every((key) => ENVELOPE_FIELDS.includes(key)) &&
    isSignInPublicKey(envelope.ephemeralPublicKey) &&
    typeof envelope.iv === "string" && IV_PATTERN.test(envelope.iv) &&
    typeof envelope.sealed === "string" &&
    SEALED_PATTERN.test(envelope.sealed);
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function boundData(
  direction: SignInCodeDirection,
  binding: SignInCodeBinding,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    new TextEncoder().encode(
      VERSION_LABEL + JSON.stringify([
        direction,
        binding.authAttemptId,
        binding.workerHostId,
        binding.personId,
      ]),
    ),
  );
}

export async function generateSignInKeyPair(): Promise<SignInKeyPair> {
  const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"]);
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return {
    publicKey: toBase64Url(new Uint8Array(raw)),
    privateKey: pair.privateKey,
  };
}

export async function importSignInPublicKey(
  encoded: string,
): Promise<CryptoKey> {
  if (!isSignInPublicKey(encoded)) {
    throw new Error("SIGN_IN_PUBLIC_KEY_INVALID");
  }
  return await crypto.subtle.importKey(
    "raw",
    fromBase64Url(encoded),
    CURVE,
    false,
    [],
  );
}

async function contentKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  info: Uint8Array<ArrayBuffer>,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey },
    privateKey,
    256,
  );
  const material = await crypto.subtle.importKey(
    "raw",
    shared,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function sealSignInCode(
  direction: SignInCodeDirection,
  binding: SignInCodeBinding,
  recipientPublicKey: string,
  code: string,
): Promise<SignInCodeEnvelope> {
  if (!isSignInCode(code)) throw new Error("SIGN_IN_CODE_INVALID");
  const recipient = await importSignInPublicKey(recipientPublicKey);
  const sender = await generateSignInKeyPair();
  const data = boundData(direction, binding);
  const key = await contentKey(sender.privateKey, recipient, data, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: data },
    key,
    new TextEncoder().encode(code),
  );
  return {
    ephemeralPublicKey: sender.publicKey,
    iv: toBase64Url(iv),
    sealed: toBase64Url(new Uint8Array(sealed)),
  };
}

export async function openSignInCode(
  direction: SignInCodeDirection,
  binding: SignInCodeBinding,
  privateKey: CryptoKey,
  envelope: SignInCodeEnvelope,
): Promise<string> {
  if (!isSignInCodeEnvelope(envelope)) {
    throw new Error("SIGN_IN_CODE_UNREADABLE");
  }
  const data = boundData(direction, binding);
  const sender = await importSignInPublicKey(envelope.ephemeralPublicKey);
  const key = await contentKey(privateKey, sender, data, "decrypt");
  const opened = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(envelope.iv),
      additionalData: data,
    },
    key,
    fromBase64Url(envelope.sealed),
  );
  const code = new TextDecoder().decode(opened);
  if (!isSignInCode(code)) throw new Error("SIGN_IN_CODE_UNREADABLE");
  return code;
}
