import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { openCoordinationFixture } from "../helpers/coordination-fixture.ts";
import {
  readPreviewCommandForStart,
  recordPreviewCommandDefault,
} from "../../apps/server/src/modules/projects/preview-command.ts";

test("admins set a repository's preview command and each start reads the current one", async () => {
  const fx = await openCoordinationFixture();
  try {
    const repositoryId = fx.repositories.api.repositoryId;
    const path = `/v1/repositories/${repositoryId}/preview-command`;
    const cookies = new Map<string, string>();
    const request = async (
      principal: typeof fx.admin,
      method: string,
      options: {
        body?: unknown;
        ifMatch?: string;
        organizationId?: string;
        target?: string;
      } = {},
    ) => {
      const cookie = cookies.get(principal.principalId) ??
        await fx.cookieFor(principal);
      cookies.set(principal.principalId, cookie);
      const headers: Record<string, string> = {
        cookie,
        origin: fx.publicBaseUrl,
        "Bakery-Organization-Id": options.organizationId ?? fx.organizationId,
      };
      if (options.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      if (method !== "GET") headers["Idempotency-Key"] = crypto.randomUUID();
      if (options.ifMatch) headers["If-Match"] = options.ifMatch;
      const response = await fx.productionApp.fetch(
        new Request(`http://test${options.target ?? path}`, {
          method,
          headers,
          body: options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
        }),
      );
      const json = await response.json().catch(() => null);
      return {
        status: response.status,
        etag: response.headers.get("etag"),
        json,
      };
    };
    const startCommand = () =>
      readPreviewCommandForStart(fx.appPg, fx.organizationId, repositoryId);

    const empty = await request(fx.developer, "GET");
    assertEquals(empty.status, 200);
    assertEquals(empty.json, {
      repositoryId,
      version: 1,
      command: null,
      commandSource: "none",
      defaultCommand: null,
      defaultSource: null,
      defaultReadable: false,
      defaultObservedAt: null,
      port: null,
      updatedAt: null,
      updatedByName: null,
    });
    assertEquals(await startCommand(), null);

    await recordPreviewCommandDefault(
      fx.appPg,
      fx.organizationId,
      repositoryId,
      {
        command: "pnpm dev",
        source: "package.json",
        readable: true,
      },
    );
    const defaulted = await request(fx.developer, "GET");
    assertEquals(defaulted.etag, '"1"');
    assertEquals(defaulted.json, {
      repositoryId,
      version: 1,
      command: "pnpm dev",
      commandSource: "default",
      defaultCommand: "pnpm dev",
      defaultSource: "package.json",
      defaultReadable: true,
      defaultObservedAt:
        (defaulted.json as { defaultObservedAt: string }).defaultObservedAt,
      port: null,
      updatedAt: null,
      updatedByName: null,
    });
    assertEquals(await startCommand(), { command: "pnpm dev", port: null });

    const forbidden = await request(fx.developer, "PUT", {
      body: { command: "bun dev", port: null },
      ifMatch: '"1"',
    });
    assertEquals(forbidden.status, 403);

    for (
      const [body, status] of [
        [{ command: "   ", port: null }, 422],
        [{ command: "pnpm dev\nrm -rf x", port: null }, 422],
        [{ command: "a".repeat(501), port: null }, 400],
        [{ command: "pnpm dev", port: 70000 }, 400],
        [{ command: "pnpm dev", port: 0 }, 400],
        [{ command: "pnpm dev", port: 1.5 }, 400],
      ] as const
    ) {
      const refused = await request(fx.admin, "PUT", { body, ifMatch: '"1"' });
      assertEquals(refused.status, status, JSON.stringify(body).slice(0, 40));
    }

    const withoutVersion = await request(fx.admin, "PUT", {
      body: { command: "bun dev", port: null },
    });
    assertEquals(withoutVersion.status, 428);

    const saved = await request(fx.admin, "PUT", {
      body: { command: "  bun run dev -- --host  ", port: 5173 },
      ifMatch: '"1"',
    });
    assertEquals(saved.status, 200);
    assertEquals(saved.json, {
      repositoryId,
      version: 2,
      command: "bun run dev -- --host",
      commandSource: "custom",
      defaultCommand: "pnpm dev",
      defaultSource: "package.json",
      defaultReadable: true,
      defaultObservedAt:
        (defaulted.json as { defaultObservedAt: string }).defaultObservedAt,
      port: 5173,
      updatedAt: (saved.json as { updatedAt: string }).updatedAt,
      updatedByName: fx.admin.displayName,
    });
    assertEquals(await startCommand(), {
      command: "bun run dev -- --host",
      port: 5173,
    });

    const stale = await request(fx.admin, "PUT", {
      body: { command: null, port: null },
      ifMatch: '"1"',
    });
    assertEquals(stale.status, 412);

    await recordPreviewCommandDefault(
      fx.appPg,
      fx.organizationId,
      repositoryId,
      {
        command: "npm run dev",
        source: "package.json",
        readable: true,
      },
    );
    assertEquals(await startCommand(), {
      command: "bun run dev -- --host",
      port: 5173,
    });

    const reset = await request(fx.admin, "PUT", {
      body: { command: null, port: null },
      ifMatch: '"2"',
    });
    assertEquals(reset.status, 200);
    assertEquals(await startCommand(), { command: "npm run dev", port: null });

    const foreign = await request(fx.outsider, "GET", {
      organizationId: fx.hostileOrganizationId,
    });
    assertEquals(foreign.status, 404);

    const archivedId = fx.repositories.web.repositoryId;
    await fx.owner`
      update bakery.repositories set archived_at = now()
       where organization_id = ${fx.organizationId} and id = ${archivedId}`;
    const archived = await request(fx.admin, "PUT", {
      body: { command: "pnpm dev", port: null },
      target: `/v1/repositories/${archivedId}/preview-command`,
      ifMatch: '"1"',
    });
    assertEquals(archived.status, 409);
  } finally {
    await fx.close();
  }
});
