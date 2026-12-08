import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type CatalogActionName,
  catalogActions,
  OrganizationRole,
} from "../../packages/contracts/src/contracts.ts";
import { implementedActions } from "../../packages/contracts/src/implemented-actions.ts";
import {
  organizationMinimumRole,
  roleSatisfies,
} from "../../apps/server/src/modules/auth/application/authority.ts";
import {
  permissionMinimumRole,
  roleHasPermission,
  type SystemRole,
} from "../../apps/server/src/modules/auth/application/permissions.ts";

test("permission role sets preserve implemented admin and developer decisions", () => {
  const implemented = new Set<CatalogActionName>(implementedActions);
  const roles = [
    { organizationRole: OrganizationRole.Admin, systemRole: "admin" },
    {
      organizationRole: OrganizationRole.Developer,
      systemRole: "developer",
    },
  ] as const satisfies readonly {
    organizationRole: typeof OrganizationRole[keyof typeof OrganizationRole];
    systemRole: SystemRole;
  }[];
  let decisions = 0;

  for (const action of catalogActions) {
    if (!implemented.has(action.action)) continue;
    const minimum = organizationMinimumRole(action.access);
    for (const role of roles) {
      const legacyDecision = minimum !== undefined &&
        roleSatisfies(role.organizationRole, minimum);
      const permissionDecision = action.permission !== null &&
        roleHasPermission(role.systemRole, action.permission);
      assertEquals(
        permissionDecision,
        legacyDecision,
        `${action.action}:${role.systemRole}`,
      );
      decisions += 1;
    }
  }

  assertEquals(decisions, implementedActions.length * roles.length);
});

test("attempt-level worker control stays admin-only", () => {
  assertEquals(permissionMinimumRole("worker:manage"), OrganizationRole.Admin);
  assertEquals(roleHasPermission("admin", "worker:manage"), true);
  for (const role of ["developer", "viewer", "guest"] as const) {
    assertEquals(roleHasPermission(role, "worker:manage"), false, role);
  }
});

test("every member who can build signs in their own provider accounts", () => {
  assertEquals(
    permissionMinimumRole("providerAccount:manageOwn"),
    OrganizationRole.Developer,
  );
  for (const role of ["admin", "developer"] as const) {
    assertEquals(roleHasPermission(role, "providerAccount:manageOwn"), true);
  }
  for (const role of ["viewer", "guest"] as const) {
    assertEquals(roleHasPermission(role, "providerAccount:manageOwn"), false);
  }
});
