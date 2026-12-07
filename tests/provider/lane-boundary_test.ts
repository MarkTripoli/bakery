import { assert, assertEquals, assertFalse, assertRejects } from "@std/assert";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";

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

Deno.test("ci.yml never opts the provider lane into real CLIs", async () => {
  const workflow = await Deno.readTextFile(".github/workflows/ci.yml");
  assertFalse(workflow.includes("BAKERY_PROVIDER_REAL_CLI"));
  assert(workflow.includes("pnpm test:provider"));
});
