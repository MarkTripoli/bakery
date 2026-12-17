/**
 * Catalog actions the audit matrix (`tests/integration/audit-auth-mutations_test.ts`)
 * covers with a success case (exactly one row) and a failure case (no row).
 * The audit-coverage rail fails when an implemented auth-resource mutation in
 * the catalog is missing here, so a new mutation cannot ship unaudited.
 */
export const AUDIT_MATRIX_ACTIONS = [
  "organizations.create",
  "organizations.update",
  "organizationMemberships.create",
  "organizationMemberships.update",
  "organizationMemberships.delete",
  "organizationInvitations.create",
  "organizationInvitations.cancel",
  "organizationInvitations.recipientAccept",
  "organizationInvitations.recipientReject",
  "browserSessions.revoke",
  "browserSessions.revokeOthers",
  "browserSessions.revokeCurrent",
  "desktopHandoffs.create",
  "connectedClients.revoke",
  "userPreferences.update",
  "installationSettings.update",
  "auditRetention.update",
  "scimConnection.create",
  "scimConnection.rotate",
  "scimConnection.revoke",
  "installationAdministrators.create",
  "installationAdministrators.revoke",
  "passwordResetLinks.create",
  "integrationAppRegistrations.begin",
  "integrationAppRegistrations.put",
  "integrationClientCredentials.put",
  "skillStorageSettings.put",
  "skillStorageSettings.verify",
  "backups.start",
  "backupRunnerCredential.issue",
  "backupSchedule.put",
  "backupPointInTime.put",
  "backupOffsite.put",
  "backupOffsite.verify",
  "telemetryDestinations.create",
  "telemetryDestinations.update",
  "telemetryDestinations.test",
  "telemetryDestinations.delete",
  "alertChannels.create",
  "alertChannels.update",
  "alertChannels.test",
  "alertChannels.rotateSecret",
  "alertChannels.delete",
  "sandboxProviders.create",
  "sandboxProviders.update",
  "sandboxProviders.test",
  "alertRules.update",
  "alerts.sendTest",
  "emailSettings.test",
  "emailSettings.put",
  "emailSettings.delete",
  "principals.create",
  "principals.update",
  "permissionGrants.create",
  "permissionGrants.delete",
  "capabilityBindings.create",
  "capabilityBindings.delete",
  "toolGatewayCalls.settle",
  "integrationGrants.create",
  "integrationGrants.delete",
  "integrationInstallations.update",
  "accessTokens.create",
  "accessTokens.revoke",
  "accessBindings.create",
  "accessBindings.delete",
  "definitionPublishGrants.create",
  "definitionPublishGrants.delete",
  "agentPowerGrants.create",
  "agentPowerGrants.delete",
  "applicationRepositoryRoles.set",
  "organizationRoles.create",
  "organizationRoles.update",
  "organizationRoles.assign",
  "organizationRoles.unassign",
  "organizationRoles.delete",
  "spendSettings.put",
  "accountSwitchingRules.put",
  "labelRules.create",
  "labelRules.update",
] as const;

export type AuditMatrixAction = (typeof AUDIT_MATRIX_ACTIONS)[number];

/** Better Auth routes recorded by the credential audit plugin and account hook. */
export const AUDIT_MATRIX_CREDENTIAL_OPERATIONS = [
  "auth.password.change",
  "auth.passkey.add",
  "auth.passkey.delete",
  "auth.passkey.rename",
  "auth.twoFactor.enable",
  "auth.twoFactor.disable",
  "auth.twoFactor.regenerateBackupCodes",
] as const;

/**
 * Auth mutations served by Better Auth plugin endpoints rather than catalog
 * actions, so the catalog-driven coverage rail cannot see them. Each needs a
 * success case (exactly one row) and a failure case (no row) in the matrix and
 * is scanned for secrets. The SSO module declares the same set; its own test
 * fails when the two lists drift.
 */
export const AUDIT_MATRIX_PLUGIN_OPERATIONS = [
  "auth.sso.provider.create",
  "auth.sso.provider.update",
  "auth.sso.provider.delete",
  "auth.sso.domain.verify",
  "auth.sso.enforcement.update",
] as const;
