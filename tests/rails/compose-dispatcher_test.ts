import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert } from "../helpers/assert.ts";

function serviceBlock(compose: string, name: string): string {
  const services = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  return services.split(/^(?= {2}[a-z][a-z0-9-]*:\n)/m).find((block) =>
    block.startsWith(`  ${name}:\n`)
  ) ?? "";
}

test("compose starts the dispatcher after the server is healthy", async () => {
  const dispatcher = serviceBlock(
    await readFile("infra/compose.yaml", "utf8"),
    "dispatcher",
  );
  assert(
    dispatcher.length > 0,
    "compose.yaml must define a dispatcher service",
  );
  assert(dispatcher.includes("scripts/run-dispatch.ts"));
  assert(dispatcher.includes("condition: service_healthy"));
  assert(!/^ {4}ports:/m.test(dispatcher));
  assert(dispatcher.includes("restart: unless-stopped"));
  assert(!dispatcher.includes("INNGEST_SIGNING_KEY"));
});

test("the default development stack starts the dispatcher", async () => {
  const script = await readFile("scripts/dev/compose-up.sh", "utf8");
  assert(/services=\([^)]*\bdispatcher\b[^)]*\)/.test(script));
});
