import { assertEquals } from "@std/assert";
import { openSecretsFixture } from "../helpers/secrets.ts";
import { createDestinationSecretReader } from "../../apps/server/src/modules/integrations/event-export-secret.ts";

Deno.test("an organization secret made through the secrets API opens for the export signer", async () => {
  const f = await openSecretsFixture();
  try {
    const value = crypto.randomUUID();
    const created = await f.request("/v1/secrets", {
      applicationId: f.applicationId,
      name: "Export signing key",
      provider: "github",
      value,
    }, crypto.randomUUID());
    assertEquals(created.status, 201, await created.clone().text());
    const { id } = await created.json() as { id: string };
    const version = await f.fixture.pgDatabase.query<{ id: string }>(
      `select active_version_id as id from bakery.secrets where id = $1`,
      [id],
    );
    const read = createDestinationSecretReader(f.fixture.pgDatabase, f.key);
    assertEquals(await read(version.rows[0]!.id), value);
    assertEquals(await read(crypto.randomUUID()), "");
  } finally {
    await f.cleanup();
  }
});
