import { test } from "node:test";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { permissionState } from "../../scripts/node-test/lane-grants.mjs";
import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { connect } from "node:net";
import { Worker } from "node:worker_threads";

const queryRun = (command: string) => permissionState({ name: "run", command });

const realCliOptIn =
  (process.env.BAKERY_PROVIDER_REAL_CLI ?? "").trim().length > 0;

test(
  "provider lane holds restricted run grants and no network" +
    (realCliOptIn
      ? " [skipped: BAKERY_PROVIDER_REAL_CLI widens the grants]"
      : ""),
  { skip: realCliOptIn },
  () => {
    assertFalse(
      permissionState({ name: "run" }) === "granted",
      "bare --allow-run would hide an unexpected host binary",
    );
    assertEquals(queryRun("/usr/bin/setsid"), "granted");
    assertEquals(queryRun("/usr/bin/kill"), "granted");
    assertFalse(
      permissionState({ name: "net" }) === "granted",
      "provider lane must not hold --allow-net",
    );
  },
);

const UNROUTABLE = "192.0.2.1";
const REFUSED = "Requires net access";

const answered = (get: typeof httpGet, url: string) =>
  new Promise((resolve, reject) => {
    const request = get(url, resolve);
    request.on("error", reject);
    request.setTimeout(
      2_000,
      () => request.destroy(new Error("the request reached the network")),
    );
  });

test("provider lane refuses http, https, name lookups and udp", {
  skip: realCliOptIn,
}, async () => {
  await assertRejects(
    () => answered(httpGet, `http://${UNROUTABLE}/`),
    Error,
    REFUSED,
  );
  await assertRejects(
    () => answered(httpsGet as typeof httpGet, `https://${UNROUTABLE}/`),
    Error,
    REFUSED,
  );
  await assertRejects(() => lookup("example.invalid"), Error, REFUSED);
  const socket = createSocket("udp4");
  try {
    await assertRejects(
      () =>
        new Promise((resolve, reject) =>
          socket.send(
            "probe",
            9,
            UNROUTABLE,
            (error) => error ? reject(error) : resolve(undefined),
          )
        ),
      Error,
      REFUSED,
    );
  } finally {
    socket.close();
  }
});

const dialled = (answer: Error | null) =>
  new Promise((resolve, reject) => {
    const socket = connect({
      host: "provider.invalid",
      port: 443,
      autoSelectFamily: false,
      lookup: (_host, _options, done) => done(answer, UNROUTABLE, 4),
    }, () => resolve(undefined));
    socket.once("error", reject);
  });

test("provider lane lets a caller's lookup refuse before the net grant", {
  skip: realCliOptIn,
}, async () => {
  await assertRejects(
    () => dialled(new Error("refused by the caller")),
    Error,
    "refused by the caller",
  );
  await assertRejects(() => dialled(null), Error, REFUSED);
});

test("provider lane reports a missing program as missing, not refused", {
  skip: realCliOptIn,
}, () => {
  const { error } = spawnSync("bakery-no-such-program");
  assertEquals((error as NodeJS.ErrnoException).code, "ENOENT");
});

test("provider lane refuses a worker built from a string", {
  skip: realCliOptIn,
}, () => {
  assertThrows(
    () => new Worker("process.exit(0)", { eval: true }),
    Error,
    REFUSED,
  );
});

test("provider lane refuses node child processes outside its run grant", {
  skip: realCliOptIn,
}, () => {
  const refused = 'Requires run access to "';
  assertThrows(() => spawn("/usr/bin/true"), Error, refused);
  assertThrows(() => spawnSync("/usr/bin/true", []), Error, refused);
  assertThrows(() => execFileSync("/usr/bin/true"), Error, refused);
  assertThrows(() => execSync("true"), Error, refused);
  execFileSync("/usr/bin/setsid", ["--version"]);
});

test("ci.yml never opts the provider lane into real CLIs", async () => {
  const workflow = await readFile(".github/workflows/ci.yml", "utf8");
  assertFalse(workflow.includes("BAKERY_PROVIDER_REAL_CLI"));
  assert(workflow.includes("pnpm test:provider"));
});
