import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { toProblem } from "../../packages/contracts/src/http.ts";
import {
  readDraftWorkerPoolSize,
  readRuntimeConfig,
} from "../../packages/config/src/env.ts";
import {
  createDraftWorkerLimiter,
  DRAFT_WORKER_REFUSAL_MESSAGES,
  DraftIsolationError,
  type DraftWorkerRefusal,
  type DraftWorkerSlot,
  workerRefusalParams,
} from "../../apps/server/src/modules/knowledge/draft-isolation.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";

const granted = (
  outcome: DraftWorkerRefusal | DraftWorkerSlot,
): DraftWorkerSlot => {
  if (typeof outcome === "string") throw new Error(`refused: ${outcome}`);
  return outcome;
};

const outcomeOf = (outcome: DraftWorkerRefusal | DraftWorkerSlot) =>
  typeof outcome === "string" ? outcome : "granted";

test("an organization may exceed its half share only while one slot stays free", () => {
  const limiter = createDraftWorkerLimiter(4);
  assertEquals(limiter.organizationShare, 2);
  const slots = [
    granted(limiter.tryAcquire("a")),
    granted(limiter.tryAcquire("a")),
    granted(limiter.tryAcquire("a")),
  ];
  assertEquals(limiter.tryAcquire("a"), "share");
  slots.push(granted(limiter.tryAcquire("b")));
  assertEquals(limiter.tryAcquire("b"), "pool");
  assertEquals(limiter.tryAcquire("a"), "pool");
  assertEquals(limiter.tryAcquire(), "pool");
  assertEquals(limiter.active, 4);
  for (const slot of slots) slot.release();
  assertEquals(limiter.active, 0);
});

test("a release gives back the organization's own count, so no phantom hold refuses the last slot (#308)", () => {
  const limiter = createDraftWorkerLimiter(4);
  const first = granted(limiter.tryAcquire("a"));
  const second = granted(limiter.tryAcquire("a"));
  granted(limiter.tryAcquire("a"));
  first.release();
  second.release();
  granted(limiter.tryAcquire("b"));
  granted(limiter.tryAcquire("b"));
  assertEquals(limiter.active, 3);
  assertEquals(outcomeOf(limiter.tryAcquire("a")), "granted");
});

test("a slot releases only what it took, once, for the organization that took it (#309)", () => {
  const limiter = createDraftWorkerLimiter(4);
  const slot = granted(limiter.tryAcquire("a"));
  granted(limiter.tryAcquire("b"));
  slot.release();
  slot.release();
  assertEquals(limiter.active, 1);
});

test("within its share an organization is never refused while the pool has room", () => {
  const limiter = createDraftWorkerLimiter(4);
  granted(limiter.tryAcquire("b"));
  granted(limiter.tryAcquire("b"));
  granted(limiter.tryAcquire("a"));
  assertEquals(limiter.tryAcquire("b"), "share");
  granted(limiter.tryAcquire("a"));
  assertEquals(limiter.active, 4);
});

test("the share is half the pool rounded up, and never zero", () => {
  for (const [max, share] of [[1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [8, 4]]) {
    assertEquals(
      createDraftWorkerLimiter(max!).organizationShare,
      share,
      `${max}`,
    );
  }
  const one = createDraftWorkerLimiter(1);
  granted(one.tryAcquire("a"));
  assertEquals(one.tryAcquire("b"), "pool");
  const two = createDraftWorkerLimiter(2);
  granted(two.tryAcquire("a"));
  assertEquals(two.tryAcquire("a"), "share");
  granted(two.tryAcquire("b"));
});

test("unscoped calls count toward the pool only", () => {
  const limiter = createDraftWorkerLimiter(2);
  const slots = [granted(limiter.tryAcquire()), granted(limiter.tryAcquire())];
  assertEquals(limiter.tryAcquire(), "pool");
  for (const slot of slots) slot.release();
  assertEquals(limiter.active, 0);
});

test("the pool size is configurable and validated", () => {
  assertEquals(readDraftWorkerPoolSize({}), undefined);
  assertEquals(
    readDraftWorkerPoolSize({ BAKERY_DRAFT_WORKER_POOL_SIZE: "" }),
    undefined,
  );
  assertEquals(
    readDraftWorkerPoolSize({ BAKERY_DRAFT_WORKER_POOL_SIZE: "8" }),
    8,
  );
  for (const bad of ["0", "-1", "1.5", "100", "four", "08"]) {
    assertThrows(
      () => readDraftWorkerPoolSize({ BAKERY_DRAFT_WORKER_POOL_SIZE: bad }),
      Error,
      "DRAFT_WORKER_POOL_SIZE_INVALID",
      bad,
    );
  }
});

test("a refused slot is a retryable 503 that names its cause and nothing else", () => {
  const render = (error: DraftIsolationError) =>
    toProblem(
      new StandardError({
        code: "DEPENDENCY_UNAVAILABLE",
        cause: error,
        ...workerRefusalParams(error),
      }),
      { requestId: "r", traceId: "t", publicBaseUrl: "https://bakery.example" },
    ) as unknown as Record<string, unknown>;
  const pool = render(
    new DraftIsolationError("unavailable", DRAFT_WORKER_REFUSAL_MESSAGES.pool),
  );
  assertEquals(pool.status, 503);
  assertEquals(pool.retryable, true);
  assertEquals(pool.reason, "draft_worker_pool_busy");
  assertEquals(pool.retryAfterSeconds, 1);
  const share = render(
    new DraftIsolationError("unavailable", DRAFT_WORKER_REFUSAL_MESSAGES.share),
  );
  assertEquals(share.reason, "draft_worker_organization_share_used");
  // Any other unavailable isolation failure carries no reason.
  const other = render(new DraftIsolationError("unavailable", "WORKER_EXIT_1"));
  assertEquals(other.reason, undefined);
  assertEquals(other.retryAfterSeconds, undefined);
  // The renderer itself only passes the allowlisted reasons through.
  const forged = toProblem(
    new StandardError({
      code: "DEPENDENCY_UNAVAILABLE",
      params: { reason: "org_b_is_busy_with_secret_project" },
    }),
    { requestId: "r", traceId: "t", publicBaseUrl: "https://bakery.example" },
  ) as unknown as Record<string, unknown>;
  assertEquals(forged.reason, undefined);
});

test("the pool size reaches the server config, never read by the app itself", () => {
  const server = {
    BAKERY_APP_DATABASE_URL: "postgres://app@127.0.0.1:5432/bakery",
    BETTER_AUTH_SECRET: "s".repeat(32),
  };
  assertEquals(
    readRuntimeConfig(server, "server").draftWorkerPoolSize,
    undefined,
  );
  assertEquals(
    readRuntimeConfig(
      { ...server, BAKERY_DRAFT_WORKER_POOL_SIZE: "6" },
      "server",
    ).draftWorkerPoolSize,
    6,
  );
  assertThrows(
    () =>
      readRuntimeConfig(
        { ...server, BAKERY_DRAFT_WORKER_POOL_SIZE: "0" },
        "server",
      ),
    Error,
    "DRAFT_WORKER_POOL_SIZE_INVALID",
  );
  assertEquals(
    readRuntimeConfig({ BAKERY_DRAFT_WORKER_POOL_SIZE: "6" }, "worker")
      .draftWorkerPoolSize,
    undefined,
  );
});

test("the app's isolation gets a pool of the configured size, else the shared default", async () => {
  const { draftIsolationOptionsFor } = await import(
    "../../apps/server/src/modules/knowledge/draft-isolation.ts"
  );
  const sized = draftIsolationOptionsFor({ draftWorkerPoolSize: 6 });
  assertEquals(sized.launcher, "systemd");
  assertEquals(sized.workerLimiter?.organizationShare, 3);
  const fromEnvironment = draftIsolationOptionsFor(
    readRuntimeConfig(
      {
        BAKERY_APP_DATABASE_URL: "postgres://app@127.0.0.1:5432/bakery",
        BETTER_AUTH_SECRET: "s".repeat(32),
        BAKERY_DRAFT_WORKER_POOL_SIZE: "8",
      },
      "server",
    ),
  );
  assertEquals(fromEnvironment.workerLimiter?.organizationShare, 4);
  // Unset: no own limiter, so the isolation uses the shared default pool.
  assertEquals(draftIsolationOptionsFor({}), { launcher: "systemd" });
});
