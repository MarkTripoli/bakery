import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";
import {
  ADMIN_ONLY_SCOPE_VERBS,
  minimalScopes,
  minimalScopesFor,
  OPERATE_SCOPE_VERBS,
  READ_SCOPE_VERBS,
  scopeAllows,
} from "../../apps/server/src/modules/auth/application/scopes.ts";

test("read scope covers only :read keys", () => {
  assert(scopeAllows("task:read", ["bakery:read"]));
  assert(!scopeAllows("task:write", ["bakery:read"]));
  assert(!scopeAllows("accessToken:manage", ["bakery:read"]));
});

test("operate covers writes but never manage keys", () => {
  assert(scopeAllows("task:read", ["bakery:operate"]));
  assert(scopeAllows("run:control", ["bakery:operate"]));
  assert(!scopeAllows("principal:manage", ["bakery:operate"]));
});

test("a verb outside the listed sets is granted only to admin", () => {
  for (const verb of ["delete", "approve", "purge"]) {
    const permission = `task:${verb}`;
    assert(!scopeAllows(permission, ["bakery:operate"]), permission);
    assert(!scopeAllows(permission, ["bakery:read"]), permission);
    assert(scopeAllows(permission, ["bakery:admin"]), permission);
    assertEquals(minimalScopes(permission), ["bakery:admin"]);
  }
});

test("every catalog permission verb is listed for exactly one scope decision", async () => {
  const source = await readFile(
    new URL(
      "../../packages/contracts/src/catalog-literals.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const start = source.indexOf("export type CatalogPermissionKey =");
  const declaration = source.slice(start, source.indexOf(";", start));
  const verbs = new Set(
    [...declaration.matchAll(/"[^":]+:([^"]+)"/g)].map((match) => match[1]!),
  );
  assert(verbs.size > 0, "catalog permission verbs");
  for (const verb of verbs) {
    const operate = OPERATE_SCOPE_VERBS.has(verb);
    const adminOnly = ADMIN_ONLY_SCOPE_VERBS.has(verb);
    assert(operate !== adminOnly, `${verb} needs one explicit scope decision`);
  }
  for (const verb of READ_SCOPE_VERBS) assert(OPERATE_SCOPE_VERBS.has(verb));
});

test("admin covers everything and unknown scopes cover nothing", () => {
  assert(scopeAllows("principal:manage", ["bakery:admin"]));
  assert(!scopeAllows("task:read", ["bakery:unknown", ""]));
  assert(!scopeAllows("task:read", []));
});

test("minimal bundles are the narrowest covering scope", () => {
  assertEquals(minimalScopes("task:read"), ["bakery:read"]);
  assertEquals(minimalScopes("task:write"), ["bakery:operate"]);
  assertEquals(minimalScopes("secret:manage"), ["bakery:admin"]);
  assertEquals(
    minimalScopesFor(["task:read", "task:write"]),
    ["bakery:operate"],
  );
  assertEquals(minimalScopesFor([]), []);
});

import {
  bearerAccessTokenSecret,
  generateAccessTokenSecret,
  normalizeTokenScopes,
  sha256Hex,
  tokenExpiryAllowed,
} from "../../apps/server/src/modules/auth/application/access-tokens.ts";

test("generated secrets are bearer-parsable and stored only as a digest", async () => {
  const minted = await generateAccessTokenSecret();
  assertEquals(
    bearerAccessTokenSecret(`Bearer ${minted.secret}`),
    minted.secret,
  );
  assertEquals(minted.digest, await sha256Hex(minted.secret));
  assert(minted.secret.startsWith(minted.prefix));
  assert(minted.prefix.length < minted.secret.length);
  assertEquals(bearerAccessTokenSecret("Bearer eyJhbGciOi.x.y"), null);
  assertEquals(bearerAccessTokenSecret(null), null);
});

test("token scopes normalize and reject unknown or empty sets", () => {
  assertEquals(
    normalizeTokenScopes(["bakery:operate", "bakery:read", "bakery:read"]),
    ["bakery:read", "bakery:operate"],
  );
  assertEquals(normalizeTokenScopes([]), null);
  assertEquals(normalizeTokenScopes(["bakery:read", "admin"]), null);
});

test("token expiry must be future and within a year", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  assert(tokenExpiryAllowed(new Date("2026-06-01T00:00:00Z"), now));
  assert(!tokenExpiryAllowed(new Date("2025-12-31T00:00:00Z"), now));
  assert(!tokenExpiryAllowed(new Date("2028-01-01T00:00:00Z"), now));
});
