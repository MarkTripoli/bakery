import { createHash } from "node:crypto";
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";
import {
  decryptInstallationSecret,
  loadSecretKey,
  SecretCipherSchema,
} from "../../../apps/server/src/modules/secrets/crypto.ts";
import {
  type R2Connection,
  type R2Credentials,
  R2CredentialsSchema,
  resolveR2Connection,
} from "../../../apps/server/src/modules/catalog/skill-storage-config.ts";
import { createSkillS3Client } from "../../../apps/server/src/modules/catalog/storage-backend.ts";
import { mapSkillS3Error } from "../../../apps/server/src/modules/catalog/s3-store.ts";
import {
  assertObjectKey,
  type ObjectKeyShape,
} from "../../../apps/server/src/modules/catalog/storage-port.ts";

export const REMOTE_READ_LIMIT = 1000;

export type RemoteObjectClient = Pick<S3Client, "send" | "destroy">;

export type RemoteStoreTarget = {
  readonly connection: R2Connection;
  readonly credentials: R2Credentials;
};

export type OpenRemoteClient = (
  target: RemoteStoreTarget,
) => RemoteObjectClient;

export const openSkillStorageClient: OpenRemoteClient = (target) =>
  createSkillS3Client(target.connection, target.credentials);

export const REMOTE_SETTINGS_SQL = `select coalesce((select json_build_object(
    'accountId', settings.account_id, 'bucket', settings.bucket,
    'endpointOverride', settings.endpoint_override,
    'secretId', version.secret_id, 'revision', version.revision,
    'keyId', version.key_id,
    'ciphertext', encode(version.ciphertext, 'base64'),
    'nonce', encode(version.nonce, 'base64'))
  from bakery.skill_storage_settings as settings
  left join bakery.secrets as secret on secret.id = settings.secret_id
    and secret.organization_id is null and secret.application_id is null
  left join bakery.secret_versions as version
    on version.id = secret.active_version_id and version.secret_id = secret.id
  where settings.id = 'installation'), 'null')`;

export const RemoteStoreRowSchema = z.object({
  accountId: z.string().describe(
    "Cloudflare account id saved in the restored settings row; validated before use.",
  ),
  bucket: z.string().describe(
    "Bucket saved in the restored settings row; validated before use.",
  ),
  endpointOverride: z.string().nullable().describe(
    "Loopback fixture endpoint saved in the restored row, or null; honoured only in a test environment.",
  ),
  secretId: z.string().describe(
    "Installation secret holding the encrypted credential pair, bound into the ciphertext.",
  ),
  revision: z.number().int().positive().describe(
    "Active credential revision, bound into the ciphertext.",
  ),
  keyId: z.string().describe(
    "Id of the secrets key the credential pair was encrypted under.",
  ),
  ciphertext: z.string().describe(
    "Base64 AES-GCM ciphertext of the credential pair, as psql encodes it.",
  ),
  nonce: z.string().describe("Base64 AES-GCM nonce of the credential pair."),
}).describe(
  "The restored database's remote file store settings and active encrypted credential version, read by the restore drill.",
);

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(
    atob(text.replace(/\s/g, "")),
    (character) => character.charCodeAt(0),
  );
}

export async function openRemoteTarget(
  rowText: string,
  keyFile: string | undefined,
  allowLoopbackEndpoint: boolean,
): Promise<RemoteStoreTarget | string> {
  const fix =
    "Check that the backup restored the skill storage settings and that the key file is the installation's, then run the drill again.";
  let raw: unknown;
  try {
    raw = JSON.parse(rowText);
  } catch {
    raw = null;
  }
  const row = RemoteStoreRowSchema.safeParse(raw);
  if (!row.success) {
    return `The restored database stores files remotely but holds no usable settings or credentials for that store. ${fix}`;
  }
  if (keyFile === undefined) {
    return "Reading the remote file store needs the secrets key file to open its saved credentials. Pass --key-file and run the drill again.";
  }
  let bytes: Uint8Array | undefined;
  try {
    const connection = resolveR2Connection({
      accountId: row.data.accountId,
      bucket: row.data.bucket,
      endpointOverride: row.data.endpointOverride,
    }, { allowLoopbackEndpoint });
    const key = await loadSecretKey({ file: keyFile, keyId: row.data.keyId });
    bytes = await decryptInstallationSecret(
      key,
      {
        secretId: row.data.secretId,
        revision: row.data.revision,
        keyId: row.data.keyId,
      },
      SecretCipherSchema.parse({
        ciphertext: fromBase64(row.data.ciphertext),
        nonce: fromBase64(row.data.nonce),
      }),
    );
    const credentials = R2CredentialsSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
    return { connection, credentials };
  } catch {
    return `The remote file store's saved settings or credentials could not be opened with this key file. ${fix}`;
  } finally {
    bytes?.fill(0);
  }
}

export type RemoteObject = {
  readonly shape: ObjectKeyShape;
  readonly objectKey: string;
  readonly sha256: string;
  readonly sizeBytes: number | null;
  readonly named: string;
  readonly fix: string;
};

export type RemoteReadResult =
  | "matches"
  | "missing"
  | "mismatch"
  | "unreadable";

export async function readRemoteObject(
  client: RemoteObjectClient,
  bucket: string,
  object: RemoteObject,
): Promise<RemoteReadResult> {
  try {
    assertObjectKey(object.shape, object.objectKey);
  } catch {
    return "mismatch";
  }
  try {
    const result = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: object.objectKey }),
    );
    if (!result.Body) return "mismatch";
    const hash = createHash("sha256");
    let size = 0;
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      size += chunk.byteLength;
    }
    const sized = object.sizeBytes === null || size === object.sizeBytes;
    return sized && hash.digest("hex") === object.sha256
      ? "matches"
      : "mismatch";
  } catch (error) {
    return mapSkillS3Error(error).code === "SKILL_FILE_NOT_FOUND"
      ? "missing"
      : "unreadable";
  }
}

export function remoteReadSelection(
  objects: readonly RemoteObject[],
  limit = REMOTE_READ_LIMIT,
): RemoteObject[] {
  const unique = [
    ...new Map(objects.map((object) => [object.objectKey, object])).values(),
  ];
  if (unique.length <= limit) return unique;
  const rank = (object: RemoteObject) =>
    createHash("sha256").update(object.objectKey).digest("hex");
  return unique
    .map((object) => ({ object, rank: rank(object) }))
    .sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0)
    .slice(0, limit)
    .map(({ object }) => object);
}

export function remoteReadProblem(
  object: RemoteObject,
  result: RemoteReadResult,
): string | null {
  if (result === "matches") return null;
  if (result === "missing") {
    return `${object.named} is missing from the remote file store. ${object.fix}`;
  }
  if (result === "mismatch") {
    return `${object.named} in the remote file store does not have its recorded size and SHA-256 ${object.sha256}. ${object.fix}`;
  }
  return `${object.named} could not be read from the remote file store. Check that this host can reach the bucket and that its saved credentials still work, then run the drill again.`;
}
