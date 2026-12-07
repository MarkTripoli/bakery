import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertThrows,
} from "@std/assert";
import { execFileSync, execSync, spawn, spawnSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { connect } from "node:net";
import { Worker } from "node:worker_threads";

const queryRun = (command: string) =>
  Deno.permissions.querySync({ name: "run", command }).state;

const realCliOptIn =
  (Deno.env.get("BAKERY_PROVIDER_REAL_CLI") ?? "").trim().length > 0;

Deno.test({
  name: "provider lane holds restricted run grants and no network" +
    (realCliOptIn
      ? " [skipped: BAKERY_PROVIDER_REAL_CLI widens the grants]"
      : ""),
  ignore: realCliOptIn,
  fn: () => {
    assertFalse(
      Deno.permissions.querySync({ name: "run" }).state === "granted",
      "bare --allow-run would hide an unexpected host binary",
    );
    assertEquals(queryRun("/usr/bin/setsid"), "granted");
    assertEquals(queryRun("/usr/bin/kill"), "granted");
    assertFalse(
      Deno.permissions.querySync({ name: "net" }).state === "granted",
      "provider lane must not hold --allow-net",
    );
  },
});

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

Deno.test({
  name: "provider lane refuses http, https, name lookups and udp",
  ignore: realCliOptIn,
  fn: async () => {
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
  },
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

Deno.test({
  name: "provider lane lets a caller's lookup refuse before the net grant",
  ignore: realCliOptIn,
  fn: async () => {
    await assertRejects(
      () => dialled(new Error("refused by the caller")),
      Error,
      "refused by the caller",
    );
    await assertRejects(() => dialled(null), Error, REFUSED);
  },
});

Deno.test({
  name: "provider lane reports a missing program as missing, not refused",
  ignore: realCliOptIn,
  fn: () => {
    const { error } = spawnSync("bakery-no-such-program");
    assertEquals((error as NodeJS.ErrnoException).code, "ENOENT");
  },
});

Deno.test({
  name: "provider lane refuses a worker built from a string",
  ignore: realCliOptIn,
  fn: () => {
    assertThrows(
      () => new Worker("process.exit(0)", { eval: true }),
      Error,
      REFUSED,
    );
  },
});

Deno.test({
  name: "provider lane refuses node child processes outside its run grant",
  ignore: realCliOptIn,
  fn: () => {
    const refused = 'Requires run access to "';
    assertThrows(() => spawn("/usr/bin/true"), Error, refused);
    assertThrows(() => spawnSync("/usr/bin/true", []), Error, refused);
    assertThrows(() => execFileSync("/usr/bin/true"), Error, refused);
    assertThrows(() => execSync("true"), Error, refused);
    execFileSync("/usr/bin/setsid", ["--version"]);
  },
});

Deno.test("ci.yml never opts the provider lane into real CLIs", async () => {
  const workflow = await Deno.readTextFile(".github/workflows/ci.yml");
  assertFalse(workflow.includes("BAKERY_PROVIDER_REAL_CLI"));
  assert(workflow.includes("pnpm test:provider"));
});
