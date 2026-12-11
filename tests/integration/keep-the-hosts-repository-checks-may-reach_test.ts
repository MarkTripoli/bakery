import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { ClaimableJob } from "@bakery/persistence";
import { openCoordinationFixture } from "../helpers/coordination-fixture.ts";
import { recordCheckHostDefaults } from "../../apps/server/src/modules/projects/check-hosts.ts";
import { withCurrentCheckHosts } from "../../apps/server/src/modules/execution/claim-application.ts";

test("admins keep the hosts a repository's checks may reach and each claim reads the current list", async () => {
  const fx = await openCoordinationFixture();
  try {
    const repositoryId = fx.repositories.api.repositoryId;
    const path = `/v1/repositories/${repositoryId}/check-hosts`;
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
    const claimedHosts = async () => {
      const job = {
        id: crypto.randomUUID(),
        action: "quality.check",
        input: {
          repositoryId,
          revision: "a".repeat(40),
          checks: ["lint"],
        },
      } as unknown as ClaimableJob;
      const assigned = await withCurrentCheckHosts(
        fx.appPg,
        fx.organizationId,
        job,
      );
      return (assigned.input as { checkHosts?: string[] }).checkHosts;
    };

    const empty = await request(fx.developer, "GET");
    assertEquals(empty.status, 200);
    assertEquals(empty.json, {
      repositoryId,
      version: 1,
      hosts: [],
      removedDefaults: [],
      defaultsReadable: false,
      updatedAt: null,
    });
    assertEquals(await claimedHosts(), []);

    await recordCheckHostDefaults(fx.appPg, fx.organizationId, repositoryId, {
      readable: true,
      hosts: [
        { host: "jsr.io", foundIn: "deno.json" },
        { host: "registry.npmjs.org", foundIn: "package.json" },
      ],
    });
    const defaults = await request(fx.developer, "GET");
    assertEquals(defaults.etag, '"1"');
    assertEquals(
      (defaults.json as { hosts: { host: string; source: string }[] }).hosts
        .map(({ host, source }) => [host, source]),
      [["jsr.io", "default"], ["registry.npmjs.org", "default"]],
    );
    assertEquals(await claimedHosts(), ["jsr.io", "registry.npmjs.org"]);

    const forbidden = await request(fx.developer, "PUT", {
      body: { hosts: ["registry.npmjs.org"] },
      ifMatch: '"1"',
    });
    assertEquals(forbidden.status, 403);

    const invalid = await request(fx.admin, "PUT", {
      body: { hosts: ["registry.npmjs.org", "https://cdn.example.com/x"] },
      ifMatch: '"1"',
    });
    assertEquals(invalid.status, 422);
    assertEquals(
      JSON.stringify(invalid.json).includes("check_host_invalid"),
      true,
    );

    const firstWithoutVersion = await request(fx.admin, "PUT", {
      body: { hosts: ["registry.npmjs.org"] },
    });
    assertEquals(firstWithoutVersion.status, 428);

    const saved = await request(fx.admin, "PUT", {
      body: { hosts: ["registry.npmjs.org", "CDN.example.com"] },
      ifMatch: '"1"',
    });
    assertEquals(saved.status, 200);
    const savedBody = saved.json as {
      version: number;
      hosts: Record<string, unknown>[];
      removedDefaults: string[];
    };
    assertEquals(savedBody.version, 2);
    assertEquals(savedBody.removedDefaults, ["jsr.io"]);
    assertEquals(savedBody.hosts.map((host) => [host.host, host.source]), [
      ["registry.npmjs.org", "default"],
      ["cdn.example.com", "added"],
    ]);
    assertEquals(savedBody.hosts[1]!.addedByName, fx.admin.displayName);
    assertEquals(typeof savedBody.hosts[1]!.addedAt, "string");
    assertEquals(await claimedHosts(), [
      "cdn.example.com",
      "registry.npmjs.org",
    ]);

    const missing = await request(fx.admin, "PUT", {
      body: { hosts: ["registry.npmjs.org"] },
    });
    assertEquals(missing.status, 428);
    const stale = await request(fx.admin, "PUT", {
      body: { hosts: ["registry.npmjs.org"] },
      ifMatch: '"7"',
    });
    assertEquals(stale.status, 412);

    await recordCheckHostDefaults(fx.appPg, fx.organizationId, repositoryId, {
      readable: true,
      hosts: [
        { host: "jsr.io", foundIn: "deno.json" },
        { host: "npm.jsr.io", foundIn: ".npmrc" },
        { host: "registry.npmjs.org", foundIn: "package.json" },
      ],
    });
    const reinspected = await request(fx.developer, "GET");
    const reinspectedBody = reinspected.json as {
      version: number;
      hosts: { host: string; source: string }[];
      removedDefaults: string[];
    };
    assertEquals(reinspectedBody.version, 2);
    assertEquals(reinspectedBody.removedDefaults, ["jsr.io"]);
    assertEquals(
      reinspectedBody.hosts.map(({ host, source }) => [host, source]),
      [
        ["npm.jsr.io", "default"],
        ["registry.npmjs.org", "default"],
        ["cdn.example.com", "added"],
      ],
    );

    const restored = await request(fx.admin, "PUT", {
      body: { hosts: ["jsr.io", "cdn.example.com"] },
      ifMatch: '"2"',
    });
    assertEquals(restored.status, 200);
    const restoredBody = restored.json as {
      hosts: { host: string; source: string; addedByName: string | null }[];
      removedDefaults: string[];
    };
    assertEquals(restoredBody.removedDefaults, [
      "npm.jsr.io",
      "registry.npmjs.org",
    ]);
    assertEquals(
      restoredBody.hosts.map(({ host, source }) => [host, source]),
      [["jsr.io", "default"], ["cdn.example.com", "added"]],
    );
    assertEquals(restoredBody.hosts[1]!.addedByName, fx.admin.displayName);
    assertEquals(await claimedHosts(), ["cdn.example.com", "jsr.io"]);

    const foreign = await request(fx.outsider, "GET", {
      organizationId: fx.hostileOrganizationId,
    });
    assertEquals(foreign.status, 404);

    const archivedId = fx.repositories.web.repositoryId;
    await fx.owner`
      update bakery.repositories set archived_at = now()
       where organization_id = ${fx.organizationId} and id = ${archivedId}`;
    const archived = await request(fx.admin, "PUT", {
      body: { hosts: ["jsr.io"] },
      target: `/v1/repositories/${archivedId}/check-hosts`,
    });
    assertEquals(archived.status, 409);
    const archivedRead = await request(fx.developer, "GET", {
      target: `/v1/repositories/${archivedId}/check-hosts`,
    });
    assertEquals(archivedRead.status, 200);
  } finally {
    await fx.close();
  }
});
