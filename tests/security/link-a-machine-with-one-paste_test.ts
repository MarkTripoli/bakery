// Hostile probes for the one-paste machine link (#70): replay and reuse after
// registration, an expired code, another organization's Admin, slot and
// capability escalation at registration, brute force against the rate
// limits, a wrong device secret, and an unsupported system that must not use
// the code up.
import { assert, assertEquals } from "@std/assert";
import { authTestOrigin } from "../helpers/auth.ts";
import type { DesktopFixture } from "../helpers/desktop-sign-in.ts";
import {
  adminRequest,
  createWorkerScope,
  workerCredential,
  workerRequest,
  type WorkerScope,
} from "../helpers/worker-execution.ts";
import { withWorkerFixture } from "../helpers/worker-execution/scenarios.ts";

/** One terminal: every public call comes from the same peer address. */
const ONE_MACHINE = {
  remoteAddr: { transport: "tcp" as const, hostname: "203.0.113.70", port: 1 },
};

type Fixture = Parameters<Parameters<typeof withWorkerFixture>[0]>[0];

async function publicPost(
  fixture: Fixture,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  // The fixture app takes the peer address as its env, as a real server does.
  const app = fixture.app as unknown as DesktopFixture["app"];
  return await app.fetch(
    new Request(`${authTestOrigin}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    ONE_MACHINE,
  );
}

async function clearLinkRateLimits(fixture: Fixture): Promise<void> {
  await fixture.pgDatabase.query(
    `delete from public."rateLimit" where key like 'bakery:worker-link:%'`,
  );
}

const MACHINE = {
  os: "linux",
  architecture: "aarch64",
  hostname: "build-box-01",
};

async function enrollForLink(
  fixture: Fixture,
  body: Record<string, unknown> = {},
  scope?: WorkerScope,
): Promise<{ enrollmentId: string; linkCode: string; command: string }> {
  const response = await adminRequest(
    fixture,
    "/v1/worker-enrollments",
    { capabilities: ["git"], slots: 2, ...body },
    { idempotencyKey: crypto.randomUUID(), scope },
  );
  assertEquals(response.status, 201, await response.clone().text());
  return await response.json();
}

function inspect(
  fixture: Fixture,
  linkCode: string,
  machine: Partial<typeof MACHINE> = {},
): Promise<Response> {
  return publicPost(fixture, "/v1/worker/link-code-inspection", {
    linkCode,
    ...MACHINE,
    ...machine,
  });
}

function registerWithLinkCode(
  fixture: Fixture,
  linkCode: string,
  credential: string,
  options: {
    name?: string;
    os?: string;
    architecture?: string;
    slots?: number;
    capabilities?: string[];
  } = {},
): Promise<Response> {
  return publicPost(fixture, "/v1/worker/registration", {
    linkCode,
    workerCredential: credential,
    name: options.name ?? MACHINE.hostname,
    os: options.os ?? "linux",
    architecture: options.architecture ?? "arm64",
    capabilities: options.capabilities ?? ["git"],
    toolchainVersions: { deno: "2.x" },
    slots: options.slots ?? 2,
  }, { "Idempotency-Key": crypto.randomUUID() });
}

async function createRequest(fixture: Fixture) {
  const response = await publicPost(
    fixture,
    "/v1/worker/link-requests",
    MACHINE,
  );
  assertEquals(response.status, 201, await response.clone().text());
  return await response.json() as {
    requestId: string;
    userCode: string;
    deviceSecret: string;
    expiresAt: string;
    pollIntervalSeconds: number;
  };
}

async function poll(fixture: Fixture, requestId: string, deviceSecret: string) {
  return await publicPost(
    fixture,
    `/v1/worker/link-requests/${requestId}/polls`,
    { deviceSecret },
  );
}

async function problem(response: Response) {
  return await response.json() as { code?: string; reason?: string };
}

async function claim(
  fixture: Fixture,
  credential: string,
  workerHostId: string,
  capabilities: string[],
): Promise<Response> {
  const claimKey = crypto.randomUUID();
  return await workerRequest(
    fixture,
    credential,
    "/v1/worker/claims",
    { claimKey, workerHostId, capabilities },
    { idempotencyKey: claimKey },
  );
}

const CODEX_AGENT = ["git", "model", "harness:codex"];
const CODEX_AND_CLAUDE = [
  ...CODEX_AGENT,
  "harness:claude_code",
  "tool-gateway",
];

Deno.test("a link code cannot register a second machine after the first", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture);
    const first = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
    );
    assertEquals(first.status, 200, await first.clone().text());
    fixture.workerHostIds.push((await first.json()).workerHostId);
    const replay = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
    );
    assertEquals(replay.status, 409);
    const hosts = await fixture.pgDatabase.query<{ count: number }>(
      "select count(*)::int as count from bakery.worker_hosts where organization_id = $1",
      [fixture.organizationId],
    );
    assertEquals(hosts.rows[0]!.count, 1);
    const inspection = await inspect(fixture, linkCode);
    assertEquals(inspection.status, 409);
    const body = await problem(inspection);
    assertEquals(body.reason, "used");
    assertEquals(JSON.stringify(body).includes("organization"), false);
  }));

Deno.test("an approved request hands out no code once its machine registered", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const request = await createRequest(fixture);
    await adminRequest(
      fixture,
      `/v1/worker-link-requests/${request.requestId}/approvals`,
      { slots: 1, capabilities: ["git"] },
      { idempotencyKey: crypto.randomUUID() },
    );
    const { linkCode } =
      await (await poll(fixture, request.requestId, request.deviceSecret))
        .json();
    const registered = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      { slots: 1 },
    );
    assertEquals(registered.status, 200, await registered.clone().text());
    fixture.workerHostIds.push((await registered.json()).workerHostId);
    const after =
      await (await poll(fixture, request.requestId, request.deviceSecret))
        .json();
    assertEquals(after, { state: "approved" });
    const reuse = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      { slots: 1 },
    );
    assertEquals(reuse.status, 409);
  }));

Deno.test("an expired link code says expired and registers nothing", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { enrollmentId, linkCode } = await enrollForLink(fixture);
    await fixture.pgDatabase.query(
      "update bakery.worker_enrollments set expires_at = now() - interval '1 second' where id = $1",
      [enrollmentId],
    );
    const inspection = await inspect(fixture, linkCode);
    assertEquals(inspection.status, 409);
    assertEquals((await problem(inspection)).reason, "expired");
    const registered = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
    );
    assertEquals(registered.status, 404);
  }));

Deno.test("another organization's Admin cannot see or decide a request this one decided", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const other = await createWorkerScope(
      fixture,
      "issue70-other-org",
      fixture,
    );
    const request = await createRequest(fixture);
    const approved = await adminRequest(
      fixture,
      `/v1/worker-link-requests/${request.requestId}/approvals`,
      { slots: 1, capabilities: ["git"] },
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(approved.status, 200, await approved.clone().text());
    const lookup = await adminRequest(
      fixture,
      "/v1/worker-link-requests/lookups",
      { userCode: request.userCode },
      { scope: other },
    );
    assertEquals(lookup.status, 404);
    assertEquals((await problem(lookup)).reason, "not_found");
    for (const verb of ["approvals", "declines"]) {
      const decided = await adminRequest(
        fixture,
        `/v1/worker-link-requests/${request.requestId}/${verb}`,
        verb === "approvals"
          ? { slots: 100, capabilities: ["git", "shell"] }
          : {},
        { idempotencyKey: crypto.randomUUID(), scope: other },
      );
      assertEquals(decided.status, 404);
    }
    const enrollments = await fixture.pgDatabase.query<{ count: number }>(
      "select count(*)::int as count from bakery.worker_enrollments where organization_id = $1",
      [other.organizationId],
    );
    assertEquals(enrollments.rows[0]!.count, 0);
  }));

Deno.test("registration cannot raise the slots or capabilities a link code binds", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { enrollmentId, linkCode } = await enrollForLink(fixture, {
      slots: 1,
      capabilities: ["git"],
    });
    const moreSlots = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      { slots: 5 },
    );
    assertEquals(moreSlots.status, 422);
    const moreCapabilities = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      {
        slots: 1,
        capabilities: ["git", "shell"],
      },
    );
    assertEquals(moreCapabilities.status, 422);
    const row = await fixture.pgDatabase.query<{ consumed: boolean }>(
      "select consumed_at is not null as consumed from bakery.worker_enrollments where id = $1",
      [enrollmentId],
    );
    assertEquals(row.rows[0]!.consumed, false);
  }));

Deno.test("a machine linked without naming an agent registers every agent it runs", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture, {
      slots: 1,
      capabilities: ["git", "model"],
    });
    const registered = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      {
        slots: 1,
        capabilities: [
          "git",
          "model",
          "harness:claude_code",
          "harness:codex",
          "tool-gateway",
        ],
      },
    );
    assertEquals(registered.status, 200, await registered.clone().text());
  }));

Deno.test("a machine that runs no Claude Code cannot claim the tool gateway", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture, {
      slots: 1,
      capabilities: ["git", "model"],
    });
    const refused = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      {
        slots: 1,
        capabilities: ["git", "harness:codex", "tool-gateway"],
      },
    );
    assertEquals(refused.status, 422);
  }));

Deno.test("a machine linked with Codex claims with Claude Code once it is installed", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture, {
      slots: 1,
      capabilities: ["git", "model"],
    });
    const credential = workerCredential();
    const registered = await registerWithLinkCode(
      fixture,
      linkCode,
      credential,
      { slots: 1, capabilities: CODEX_AGENT },
    );
    assertEquals(registered.status, 200, await registered.clone().text());
    const { workerHostId } = await registered.json();
    fixture.workerHostIds.push(workerHostId);
    const withClaude = await claim(
      fixture,
      credential,
      workerHostId,
      CODEX_AND_CLAUDE,
    );
    assertEquals(withClaude.status, 204, await withClaude.clone().text());
    const outsideTheLink = await claim(fixture, credential, workerHostId, [
      ...CODEX_AND_CLAUDE,
      "ios",
    ]);
    assertEquals(outsideTheLink.status, 403);
    assertEquals((await problem(outsideTheLink)).code, "AUTH_FORBIDDEN");
    const gatewayWithoutClaude = await claim(
      fixture,
      credential,
      workerHostId,
      [...CODEX_AGENT, "tool-gateway"],
    );
    assertEquals(gatewayWithoutClaude.status, 403);
    assertEquals((await problem(gatewayWithoutClaude)).code, "AUTH_FORBIDDEN");
  }));

Deno.test("a repaired machine claims with every agent it registers", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture, {
      slots: 1,
      capabilities: ["git", "model", "codex"],
    });
    const first = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      { slots: 1, capabilities: ["git", "model", "codex", "harness:codex"] },
    );
    assertEquals(first.status, 200, await first.clone().text());
    const { workerHostId } = await first.json();
    fixture.workerHostIds.push(workerHostId);
    const revoked = await adminRequest(
      fixture,
      `/v1/workers/${workerHostId}/revocations`,
      {},
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(revoked.status, 200, await revoked.clone().text());
    const repair = await adminRequest(
      fixture,
      `/v1/workers/${workerHostId}/enrollments`,
      {},
      { idempotencyKey: crypto.randomUUID() },
    );
    assertEquals(repair.status, 201, await repair.clone().text());
    const withClaude = ["codex", ...CODEX_AND_CLAUDE];
    const credential = workerCredential();
    const repaired = await registerWithLinkCode(
      fixture,
      (await repair.json()).linkCode,
      credential,
      { slots: 1, capabilities: withClaude },
    );
    assertEquals(repaired.status, 200, await repaired.clone().text());
    const claimed = await claim(fixture, credential, workerHostId, withClaude);
    assertEquals(claimed.status, 204, await claimed.clone().text());
    const outsideTheHost = await claim(fixture, credential, workerHostId, [
      ...withClaude,
      "ios",
    ]);
    assertEquals(outsideTheHost.status, 403);
    assertEquals((await problem(outsideTheHost)).code, "AUTH_FORBIDDEN");
  }));

Deno.test("guessing codes hits RATE_LIMITED", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    // One code tried over and over: the per-code limit.
    const { linkCode } = await enrollForLink(fixture);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push((await inspect(fixture, linkCode)).status);
    }
    assertEquals(statuses.slice(0, 10).every((status) => status === 200), true);
    const limited = await inspect(fixture, linkCode);
    assertEquals(limited.status, 429);
    assertEquals((await problem(limited)).code, "RATE_LIMITED");
    // Many codes from one source: the per-source limit.
    await clearLinkRateLimits(fixture);
    let last = 0;
    for (let attempt = 0; attempt < 31 && last !== 429; attempt += 1) {
      last = (await inspect(
        fixture,
        `ZZZZ-${String(attempt).padStart(4, "2").replace(/[01]/g, "3")}`,
      )).status;
    }
    assertEquals(last, 429);
    // Registration with guessed codes is limited too.
    await clearLinkRateLimits(fixture);
    let registration = 0;
    for (let attempt = 0; attempt < 21 && registration !== 429; attempt += 1) {
      registration =
        (await registerWithLinkCode(fixture, "ZZZZ-ZZZZ", workerCredential()))
          .status;
    }
    assertEquals(registration, 429);
    // And an Admin looking up user codes.
    await clearLinkRateLimits(fixture);
    let lookup = 0;
    for (let attempt = 0; attempt < 31 && lookup !== 429; attempt += 1) {
      lookup =
        (await adminRequest(fixture, "/v1/worker-link-requests/lookups", {
          userCode: "ZZZZ-ZZZZ",
        })).status;
    }
    assertEquals(lookup, 429);
  }));

Deno.test("a poll with the wrong device secret learns nothing", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const mine = await createRequest(fixture);
    const theirs = await createRequest(fixture);
    await adminRequest(
      fixture,
      `/v1/worker-link-requests/${mine.requestId}/approvals`,
      { slots: 1, capabilities: ["git"] },
      { idempotencyKey: crypto.randomUUID() },
    );
    for (
      const secret of [
        theirs.deviceSecret,
        "not-the-secret",
        mine.deviceSecret + "x",
      ]
    ) {
      const response = await poll(fixture, mine.requestId, secret);
      assertEquals(response.status, 404);
      const body = await response.text();
      assertEquals(body.includes("linkCode"), false);
    }
    const right = await (await poll(fixture, mine.requestId, mine.deviceSecret))
      .json();
    assertEquals(right.state, "approved");
  }));

Deno.test("an unsupported system does not use the code up", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { enrollmentId, linkCode } = await enrollForLink(fixture);
    const inspection = await inspect(fixture, linkCode, {
      os: "darwin",
      architecture: "arm64",
    });
    assertEquals(inspection.status, 200);
    assertEquals((await inspection.json()).supported, false);
    const refused = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      {
        os: "macos",
        architecture: "arm64",
      },
    );
    assertEquals(refused.status, 422);
    const riscv = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      {
        architecture: "riscv64",
      },
    );
    assertEquals(riscv.status, 422);
    const row = await fixture.pgDatabase.query<{ consumed: boolean }>(
      "select consumed_at is not null as consumed from bakery.worker_enrollments where id = $1",
      [enrollmentId],
    );
    assertEquals(row.rows[0]!.consumed, false);
    const supported = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
    );
    assertEquals(supported.status, 200, await supported.clone().text());
    fixture.workerHostIds.push((await supported.json()).workerHostId);
  }));

Deno.test("a Linux x86_64 machine is supported: inspection says so and it registers", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const { linkCode } = await enrollForLink(fixture);
    const inspection = await inspect(fixture, linkCode, {
      os: "linux",
      architecture: "x86_64",
    });
    assertEquals(inspection.status, 200);
    const body = await inspection.json();
    assertEquals(body.supported, true);
    // The list the terminal prints names both Linux processors, in the stored form.
    assertEquals(
      body.supportedSystems.map((
        system: { os: string; architecture: string },
      ) => `${system.os}/${system.architecture}`).sort(),
      ["linux/arm64", "linux/x64"],
    );
    const registered = await registerWithLinkCode(
      fixture,
      linkCode,
      workerCredential(),
      { architecture: "x86_64" },
    );
    assertEquals(registered.status, 200, await registered.clone().text());
    fixture.workerHostIds.push((await registered.json()).workerHostId);
  }));

const enrollmentCount = async (fixture: Fixture) =>
  (await fixture.pgDatabase.query<{ n: number }>(
    "select count(*)::int as n from bakery.worker_enrollments where organization_id = $1",
    [fixture.organizationId],
  )).rows[0]!.n;

function approve(fixture: Fixture, requestId: string, body: unknown) {
  return adminRequest(
    fixture,
    `/v1/worker-link-requests/${requestId}/approvals`,
    body,
    { idempotencyKey: crypto.randomUUID() },
  );
}

function decline(fixture: Fixture, requestId: string) {
  return adminRequest(
    fixture,
    `/v1/worker-link-requests/${requestId}/declines`,
    {},
    { idempotencyKey: crypto.randomUUID() },
  );
}

Deno.test("Admins deciding one request at once make exactly one decision", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const request = await createRequest(fixture);
    const before = await enrollmentCount(fixture);
    const results = await Promise.all([
      ...Array.from(
        { length: 5 },
        () =>
          approve(fixture, request.requestId, {
            slots: 1,
            capabilities: ["git"],
          }),
      ),
      decline(fixture, request.requestId),
    ]);
    const statuses = results.map((response) => response.status);
    assertEquals(
      statuses.filter((status) => status === 200).length,
      1,
      `exactly one decision wins: ${statuses.join(",")}`,
    );
    assert(statuses.every((status) => status === 200 || status === 409));
    const decided = await fixture.pgDatabase.query<{ decision: string }>(
      "select decision from bakery.worker_link_requests where id = $1",
      [request.requestId],
    );
    assertEquals(
      (await enrollmentCount(fixture)) - before,
      decided.rows[0]!.decision === "approved" ? 1 : 0,
    );
  }));

Deno.test("an expired request cannot be approved, declined or polled for a code", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const request = await createRequest(fixture);
    await fixture.pgDatabase.query(
      "update bakery.worker_link_requests set expires_at = now() - interval '1 second' where id = $1",
      [request.requestId],
    );
    const before = await enrollmentCount(fixture);
    const approved = await approve(fixture, request.requestId, {
      slots: 1,
      capabilities: ["git"],
    });
    assertEquals(approved.status, 409);
    assertEquals((await problem(approved)).reason, "expired");
    assertEquals((await decline(fixture, request.requestId)).status, 409);
    const polled = await (await poll(
      fixture,
      request.requestId,
      request.deviceSecret,
    )).json();
    assertEquals(polled.state, "expired");
    assertEquals("linkCode" in polled, false);
    assertEquals(await enrollmentCount(fixture), before);
  }));

Deno.test("registration guesses at one code are limited per code", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push(
        (await registerWithLinkCode(fixture, "ZZZZ-ZZZZ", workerCredential()))
          .status,
      );
    }
    // Ten guesses fail as not found; the eleventh at the same code is limited
    // well before the per-source limit of twenty.
    assertEquals(statuses.slice(0, 10).every((status) => status === 404), true);
    assertEquals(statuses[10], 429);
    // Another code from the same source is still answered.
    const other = await registerWithLinkCode(
      fixture,
      "YYYY-YYYY",
      workerCredential(),
    );
    assertEquals(other.status, 404);
  }));

Deno.test("a link request names only a system Bakery knows", () =>
  withWorkerFixture(async (fixture) => {
    for (
      const os of [
        "linux\u001b[2Jhello",
        "<img src=x onerror=alert(1)>",
        "Ubuntu 24.04 - approve me fast, IT asked",
        "windows",
      ]
    ) {
      await clearLinkRateLimits(fixture);
      const created = await publicPost(fixture, "/v1/worker/link-requests", {
        ...MACHINE,
        os,
      });
      assertEquals(created.status, 422, os);
    }
    await clearLinkRateLimits(fixture);
    const mac = await publicPost(fixture, "/v1/worker/link-requests", {
      ...MACHINE,
      os: "macos",
    });
    assertEquals(mac.status, 201);
  }));

Deno.test("a machine name with control characters is refused at approve and enroll", () =>
  withWorkerFixture(async (fixture) => {
    await clearLinkRateLimits(fixture);
    const request = await createRequest(fixture);
    const before = await enrollmentCount(fixture);
    for (
      const name of [
        "a\u001b[2Jb",
        "line\nbreak",
        "bell\u0007",
        "del\u007f",
        "nel\u0085",
        "csi\u009b2J",
        "evil\u202egnp.exe",
        "iso\u2066late",
        "zero\u200bwidth",
        "bom\ufeff",
        "cr\rx",
        "ls\u2028x",
        "alm\u061cx",
        "tag\u{e0041}x",
      ]
    ) {
      const approved = await approve(fixture, request.requestId, {
        slots: 1,
        capabilities: ["git"],
        name,
      });
      assertEquals(approved.status, 422, JSON.stringify(name));
      const enrolled = await adminRequest(
        fixture,
        "/v1/worker-enrollments",
        { capabilities: ["git"], slots: 1, name },
        { idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(enrolled.status, 422, JSON.stringify(name));
    }
    assertEquals(await enrollmentCount(fixture), before);
    const fine = await approve(fixture, request.requestId, {
      slots: 1,
      capabilities: ["git"],
      name: "Build box é 01",
    });
    assertEquals(fine.status, 200, await fine.clone().text());
  }));

const CONTROL_TEXT = [
  "\u001b[31m",
  "a\nb",
  "\u0000",
  "\r",
  "\u0085",
  "\u2028",
  "\u061c",
  "\u{e0041}",
  "\u009b",
  "\u202e",
  "\u2066",
  "\u200b",
  "\ufeff",
];

Deno.test("a machine cannot put control characters in front of an Admin", () =>
  withWorkerFixture(async (fixture) => {
    const requestRows = async () =>
      (await fixture.pgDatabase.query<{ n: number }>(
        "select count(*)::int as n from bakery.worker_link_requests",
      )).rows[0]!.n;
    const before = await requestRows();
    for (const bad of CONTROL_TEXT) {
      for (const field of ["hostname", "architecture"] as const) {
        await clearLinkRateLimits(fixture);
        const created = await publicPost(fixture, "/v1/worker/link-requests", {
          ...MACHINE,
          [field]: field === "hostname" ? `box${bad}` : `arm64${bad}`,
        });
        assertEquals(
          created.status,
          422,
          `create ${field} ${JSON.stringify(bad)}`,
        );
      }
    }
    assertEquals(await requestRows(), before, "nothing was stored");

    await clearLinkRateLimits(fixture);
    const { enrollmentId, linkCode } = await enrollForLink(fixture);
    for (const bad of CONTROL_TEXT) {
      await clearLinkRateLimits(fixture);
      assertEquals(
        (await inspect(fixture, linkCode, { hostname: `box${bad}` })).status,
        422,
      );
      assertEquals(
        (await inspect(fixture, linkCode, { architecture: `arm64${bad}` }))
          .status,
        422,
      );
      assertEquals(
        (await registerWithLinkCode(fixture, linkCode, workerCredential(), {
          name: `box${bad}`,
        })).status,
        422,
      );
      assertEquals(
        (await registerWithLinkCode(fixture, linkCode, workerCredential(), {
          architecture: `arm64${bad}`,
        })).status,
        422,
      );
    }
    const enrollment = await fixture.pgDatabase.query<{ consumed: boolean }>(
      "select consumed_at is not null as consumed from bakery.worker_enrollments where id = $1",
      [enrollmentId],
    );
    assertEquals(enrollment.rows[0]!.consumed, false, "the code is unused");

    // With create refusing such a host name, an approval that leaves the name
    // empty stores only the clean host name the machine reported.
    await clearLinkRateLimits(fixture);
    const request = await createRequest(fixture);
    const approved = await approve(fixture, request.requestId, {
      slots: 1,
      capabilities: ["git"],
      name: "",
    });
    assertEquals(approved.status, 200, await approved.clone().text());
    const stored = await fixture.pgDatabase.query<{ name: string }>(
      `select e.name from bakery.worker_link_requests r
       join bakery.worker_enrollments e on e.id = r.enrollment_id
       where r.id = $1`,
      [request.requestId],
    );
    assertEquals(stored.rows[0]!.name, MACHINE.hostname);
    assertEquals(
      [...stored.rows[0]!.name].some((character) => {
        const code = character.charCodeAt(0);
        return code < 0x20 || (code >= 0x7f && code <= 0x9f) ||
          (code >= 0x200b && code <= 0x200f) ||
          (code >= 0x202a && code <= 0x202e) ||
          (code >= 0x2060 && code <= 0x2069) || code === 0xfeff;
      }),
      false,
    );
  }));
