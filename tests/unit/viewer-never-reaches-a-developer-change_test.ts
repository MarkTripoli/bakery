import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import type { ActionDefinition } from "../../packages/contracts/src/action-registry.ts";
import {
  type ActionAccess,
  type CatalogActionName,
  catalogActions,
  contractSchemas,
  OrganizationContextPolicy,
  organizationId as asOrganizationId,
  OrganizationRole,
  type OrganizationRole as OrganizationRoleValue,
  principalId as asPrincipalId,
  PrincipalType,
} from "../../packages/contracts/src/contracts.ts";
import type { OrganizationActor } from "../../apps/server/src/modules/auth/application/authority.ts";
import { authorizeOrganizationAction } from "../../apps/server/src/modules/auth/application/authorize.ts";
import {
  accessMinimumRole,
  rolePermissions,
} from "../../apps/server/src/modules/auth/application/permissions.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";

const readMethods = new Set(["GET", "HEAD"]);

const definition = (
  catalog: (typeof catalogActions)[number],
): ActionDefinition => ({
  name: catalog.action as CatalogActionName,
  method: catalog.method as ActionDefinition["method"],
  path: catalog.path,
  input: contractSchemas.Empty,
  output: contractSchemas.NoContent,
  policy: {
    type: "query" as const,
    access: catalog.access as ActionAccess,
    authorize: () => undefined,
    organizationContext: OrganizationContextPolicy.RequiredAuthenticatedContext,
  },
  handler: () => null,
});

const member = (role: OrganizationRoleValue): OrganizationActor => ({
  subject: {
    principalId: asPrincipalId("00000000-0000-4000-8000-0000000000e1"),
    principalType: PrincipalType.Human,
    displayName: "Member",
  },
  organizationId: asOrganizationId("00000000-0000-4000-8000-0000000000e2"),
  role,
  capabilities: [],
});

const viewerKeys = new Set<string>(rolePermissions.viewer);

const developerChangesOnViewerKeys = catalogActions.filter((catalog) =>
  catalog.permission !== null &&
  viewerKeys.has(catalog.permission) &&
  !readMethods.has(catalog.method.toUpperCase()) &&
  accessMinimumRole(catalog.access as ActionAccess) ===
    OrganizationRole.Developer
);

test("a viewer is refused every Developer action that changes something", () => {
  assert(developerChangesOnViewerKeys.length > 0);
  for (const catalog of developerChangesOnViewerKeys) {
    const action = definition(catalog);
    authorizeOrganizationAction(action, member(OrganizationRole.Developer));
    const error = assertThrows(
      () =>
        authorizeOrganizationAction(action, member(OrganizationRole.Viewer)),
      StandardError,
    );
    assertEquals(error.code, "AUTH_FORBIDDEN", catalog.action);
  }
});

test("a viewer keeps the Developer reads the role was given", () => {
  const read = catalogActions.find((catalog) =>
    catalog.action === "workflows.get"
  );
  assert(read);
  authorizeOrganizationAction(
    definition(read),
    member(OrganizationRole.Viewer),
  );
});

test("an exact grant still lets a viewer run that one action", () => {
  const validate = catalogActions.find((catalog) =>
    catalog.action === "workflows.validate"
  );
  assert(validate);
  authorizeOrganizationAction(definition(validate), {
    ...member(OrganizationRole.Viewer),
    capabilities: ["workflows.validate"],
  });
});
