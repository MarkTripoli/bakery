import { Buffer } from "node:buffer";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
} from "node:crypto";
export type ReleaseTargetEntry = Readonly<{
  file: string;
  size: number;
  sha256: string;
}>;

export type ManifestInput = Readonly<{
  release: string;
  issuedAt: Date;
  expiresAt: Date;
  protocol: Readonly<{ min: number; max: number }>;
  stateFormat: number;
  targets: Readonly<Record<string, ReleaseTargetEntry>>;
}>;

export type ReleaseConfigInput = Readonly<{
  release: string;
  repository: string;
  publicKeys: readonly string[];
  protocol: number;
  stateFormat: number;
}>;

export class ReleaseSigningError extends Error {}

const ED25519_SPKI_PREFIX = "302a300506032b6570032100";
const RAW_PUBLIC_KEY = /^[A-Za-z0-9+/]{43}=$/;

export function releaseKeyId(publicKey: string): string {
  return `release-${
    createHash("sha256").update(rawPublicKey(publicKey)).digest("hex").slice(
      0,
      16,
    )
  }`;
}

export function rawPublicKey(publicKey: string): Buffer {
  const raw = RAW_PUBLIC_KEY.test(publicKey)
    ? Buffer.from(publicKey, "base64")
    : Buffer.alloc(0);
  if (raw.byteLength !== 32 || raw.toString("base64") !== publicKey) {
    throw new ReleaseSigningError(
      "A release public key must be a raw 32-byte Ed25519 key in base64.",
    );
  }
  return raw;
}

export function parsePublicKeys(text: string): string[] {
  const keys = text.split(/[\s,]+/).filter((key) => key !== "");
  if (keys.length === 0) {
    throw new ReleaseSigningError(
      "At least one release public key is required.",
    );
  }
  for (const key of keys) rawPublicKey(key);
  return keys;
}

export function readSigningKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: pem, format: "pem" });
  } catch {
    throw new ReleaseSigningError(
      "The signing key is not a PKCS#8 PEM private key.",
    );
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new ReleaseSigningError("The signing key is not an Ed25519 key.");
  }
  return key;
}

export function publicKeyOf(privateKey: KeyObject): string {
  const der = createPublicKey(privateKey).export({
    format: "der",
    type: "spki",
  });
  if (der.subarray(0, 12).toString("hex") !== ED25519_SPKI_PREFIX) {
    throw new ReleaseSigningError("The signing key is not an Ed25519 key.");
  }
  return der.subarray(12).toString("base64");
}

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function signManifest(
  privateKey: KeyObject,
  input: ManifestInput,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      schema: 1,
      release: input.release,
      issuedAt: input.issuedAt.toISOString(),
      expiresAt: input.expiresAt.toISOString(),
      protocol: { min: input.protocol.min, max: input.protocol.max },
      stateFormat: input.stateFormat,
      targets: input.targets,
    }),
    "utf8",
  );
  return JSON.stringify({
    keyId: releaseKeyId(publicKeyOf(privateKey)),
    payload: payload.toString("base64"),
    signature: sign(null, payload, privateKey).toString("base64"),
  });
}

export function releaseConfigSource(input: ReleaseConfigInput): string {
  const trustRoot = input.publicKeys.map((publicKey) => ({
    keyId: releaseKeyId(publicKey),
    publicKey,
  }));
  const config = {
    release: input.release,
    origin: { kind: "github-releases", repository: input.repository },
    trustRoot,
    protocol: input.protocol,
    stateFormat: input.stateFormat,
  };
  return [
    'import type { ReleaseConfig } from "./bootstrap.ts";',
    "",
    `export const RELEASE_CONFIG: ReleaseConfig | undefined = ${
      JSON.stringify(config, null, 2)
    };`,
    "",
  ].join("\n");
}

export function argument(args: readonly string[], name: string): string {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new ReleaseSigningError(`Missing --${name}.`);
  }
  return value;
}

export function argumentList(args: readonly string[], name: string): string[] {
  const values = args.flatMap((arg, at) =>
    arg === `--${name}` ? [argument(args.slice(at), name)] : []
  );
  return values.length === 0 ? [argument(args, name)] : values;
}

export function integerArgument(args: readonly string[], name: string): number {
  const value = argument(args, name);
  if (!/^[0-9]{1,7}$/.test(value)) {
    throw new ReleaseSigningError(`--${name} must be a whole number.`);
  }
  return Number(value);
}
