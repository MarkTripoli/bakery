import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";

function serviceBlock(compose: string, name: string): string {
  const services = compose.split(/^services:\n/m)[1]?.split(/^\S/m)[0] ?? "";
  return services.split(/^(?= {2}[a-z][a-z0-9-]*:\n)/m).find((block) =>
    block.startsWith(`  ${name}:\n`)
  ) ?? "";
}

test("the server runs as the uid that owns the host files it mounts", async () => {
  const server = serviceBlock(
    await readFile("infra/compose.yaml", "utf8"),
    "server",
  );
  assert(
    server.includes(
      'user: "${BAKERY_SERVER_UID:-1000}:${BAKERY_SERVER_GID:-1000}"',
    ),
  );
  assert(
    / {6}skill-root:\n {8}condition: service_completed_successfully/.test(
      server,
    ),
  );
});

test("skill-root hands the skill volume to the server uid with only the capabilities it needs", async () => {
  const step = serviceBlock(
    await readFile("infra/compose.yaml", "utf8"),
    "skill-root",
  );
  assert(step.includes('cap_drop: ["ALL"]'));
  assert(step.includes('cap_add: ["CHOWN", "FOWNER", "DAC_OVERRIDE"]'));
  assert(step.includes("network_mode: none"));
  assert(step.includes("chmod 0700 /var/lib/bakery/skills"));
  assertEquals(
    step.match(/\$\$BAKERY_SERVER_UID:\$\$BAKERY_SERVER_GID/g)?.length,
    2,
  );
});
