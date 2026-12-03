import type { PgDatabase } from "../../platform/database.ts";
import type { SecretsKeyConfig } from "@bakery/config";
import {
  decryptInstallationSecret,
  decryptSecret,
  loadSecretKey,
  type SecretCipher,
  SecretCipherSchema,
} from "../secrets/crypto.ts";

type SecretVersionRow = {
  secret_id: string;
  organization_id: string | null;
  application_id: string | null;
  installation_owned: boolean;
  revision: number;
  key_id: string;
  ciphertext: string;
  nonce: string;
};

async function openSecretVersion(
  key: CryptoKey,
  row: SecretVersionRow,
  cipher: SecretCipher,
): Promise<Uint8Array> {
  if (
    row.installation_owned || row.organization_id === null ||
    row.application_id === null
  ) {
    return await decryptInstallationSecret(key, {
      secretId: row.secret_id,
      revision: row.revision,
      keyId: row.key_id,
    }, cipher);
  }
  return await decryptSecret(key, {
    organizationId: row.organization_id,
    applicationId: row.application_id,
    secretId: row.secret_id,
    revision: row.revision,
    keyId: row.key_id,
  }, cipher);
}

export function createDestinationSecretReader(
  database: PgDatabase,
  secretsKey: SecretsKeyConfig | undefined,
): (secretVersionId: string) => Promise<string> {
  return async (secretVersionId) => {
    const result = await database.query<SecretVersionRow>(
      `select version.secret_id, secret.organization_id,
              secret.application_id,
              secret.integration_installation_id is not null
                as installation_owned,
              version.revision, version.key_id,
              version.ciphertext, version.nonce
         from bakery.secret_versions as pinned
         join bakery.secrets as secret on secret.id = pinned.secret_id
         join bakery.secret_versions as version
           on version.id = secret.active_version_id
        where pinned.id = $1
          and secret.revoked_at is null
          and (secret.expires_at is null or secret.expires_at > now())
          and (version.expires_at is null or version.expires_at > now())`,
      [secretVersionId],
    );
    const row = result.rows[0];
    if (row === undefined) return "";
    try {
      const opened = await openSecretVersion(
        await loadSecretKey(secretsKey),
        row,
        SecretCipherSchema.parse({
          ciphertext: row.ciphertext,
          nonce: row.nonce,
        }),
      );
      return new TextDecoder().decode(opened);
    } catch {
      return "";
    }
  };
}
