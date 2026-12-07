import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { OrganizationRole } from "../../packages/contracts/src/contracts.ts";
import { seesEveryone } from "../../apps/server/src/modules/execution/provider-sign-ins.ts";

function actorWith(role: string, tokenScopes?: string[]) {
  return {
    subject: { principalType: "human" },
    role,
    capabilities: [],
    customRole: undefined,
    tokenScopes,
  } as never;
}

test("an Admin sees everyone's sign-ins on a machine and a Developer sees only their own", () => {
  assertEquals(seesEveryone(actorWith(OrganizationRole.Admin)), true);
  assertEquals(seesEveryone(actorWith(OrganizationRole.Developer)), false);
});

test("an Admin on a read-only token sees only their own sign-ins instead of an error", () => {
  assertEquals(
    seesEveryone(actorWith(OrganizationRole.Admin, ["bakery:read"])),
    false,
  );
  assertEquals(
    seesEveryone(actorWith(OrganizationRole.Admin, ["bakery:admin"])),
    true,
  );
});

test("a fault other than a refusal is not read as a narrow view", () => {
  const broken = {
    subject: { principalType: "human" },
    role: OrganizationRole.Admin,
    capabilities: null,
  } as never;
  assertThrows(() => seesEveryone(broken));
});
