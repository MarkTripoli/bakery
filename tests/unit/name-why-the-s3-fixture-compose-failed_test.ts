import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createServer } from "node:net";
import {
  composeFailureMessage,
  freeHostPort,
  isHostPortConflict,
  retryOnPortConflict,
} from "../helpers/skill-s3-fixture.ts";

const CONFLICT = new Error(
  "Bind for 127.0.0.1:9090 failed: port is already allocated",
);

test("a port conflict resets and starts again until it succeeds", async () => {
  let starts = 0;
  let resets = 0;
  await retryOnPortConflict(
    () => {
      starts++;
      return starts < 3 ? Promise.reject(CONFLICT) : Promise.resolve();
    },
    () => {
      resets++;
      return Promise.resolve();
    },
  );
  assertEquals(starts, 3);
  assertEquals(resets, 2);
});

test("a port conflict that never clears gives up after the last attempt", async () => {
  let starts = 0;
  let resets = 0;
  let thrown: unknown;
  try {
    await retryOnPortConflict(
      () => {
        starts++;
        return Promise.reject(CONFLICT);
      },
      () => {
        resets++;
        return Promise.resolve();
      },
      5,
    );
  } catch (error) {
    thrown = error;
  }
  assertEquals(thrown, CONFLICT);
  assertEquals(starts, 5);
  assertEquals(resets, 4);
});

test("a failure that is not a port conflict is not retried", async () => {
  let starts = 0;
  const other = new Error("network test-access: pool overlaps");
  let thrown: unknown;
  try {
    await retryOnPortConflict(
      () => {
        starts++;
        return Promise.reject(other);
      },
      () => Promise.resolve(),
    );
  } catch (error) {
    thrown = error;
  }
  assertEquals(thrown, other);
  assertEquals(starts, 1);
});

test("a taken published port is recognised as a conflict worth retrying", () => {
  assertEquals(
    isHostPortConflict(
      composeFailureMessage(
        1,
        "Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint x",
      ),
    ),
    true,
  );
  assertEquals(
    isHostPortConflict(
      "Bind for 127.0.0.1:9090 failed: port is already allocated",
    ),
    true,
  );
  assertEquals(
    isHostPortConflict("network test-access: pool overlaps"),
    false,
  );
});

test("the fixture picks a host port nothing is listening on", async () => {
  const port = await freeHostPort();
  assertEquals(Number.isInteger(port) && port > 0 && port < 65536, true);
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });
});

test("a failed compose names its exit code and what it printed", () => {
  assertEquals(
    composeFailureMessage(1, "network test-access: pool overlaps\n"),
    "S3_FIXTURE_COMPOSE_FAILED_1: network test-access: pool overlaps",
  );
});

test("a failed compose that printed nothing keeps the bare code", () => {
  assertEquals(
    composeFailureMessage(125, "  \n"),
    "S3_FIXTURE_COMPOSE_FAILED_125",
  );
});

test("a long compose error keeps its last two thousand characters", () => {
  const message = composeFailureMessage(1, `${"a".repeat(3000)}end`);
  assertEquals(message.length, "S3_FIXTURE_COMPOSE_FAILED_1: ".length + 2000);
  assertEquals(message.endsWith("end"), true);
});
