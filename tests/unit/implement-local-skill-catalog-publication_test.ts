import { test } from "node:test";
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "../helpers/assert.ts";
import type { JsonValue } from "../../packages/contracts/src/contracts.ts";
import { canonicalJson } from "../../apps/server/src/platform/canonical-json.ts";
import {
  deriveSkillPublicationIdentity,
  deriveSkillVersionId,
  skillObjectKey,
} from "../../apps/server/src/modules/catalog/identity.ts";
import {
  SkillFileStore,
  SkillFileStoreError,
} from "../../apps/server/src/modules/catalog/storage.ts";
import {
  type LocalSkillVersionInput,
  MAX_DECODED_FILE_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_PATH_LENGTH,
  MAX_UPLOAD_FILES,
  validateLocalSkillVersion,
} from "../../apps/server/src/modules/catalog/validation.ts";
import {
  checksumSql,
  loadMigrations,
  MigrationOwner,
  validateMigrations,
} from "../../apps/server/src/platform/migration-definition.ts";
import {
  assertMigrationAppendOrder,
  bakeryPlatformMigrationSource,
  LATE_LANDED_MIGRATIONS,
} from "../../apps/server/src/platform/migrate.ts";
import { agentsBakeryMigrationSource } from "../../apps/server/src/modules/agents/migrations.ts";
import { repositoryRulesBakeryMigrationSource } from "../../apps/server/src/modules/repository-rules/migrations.ts";
import { artifactKindsBakeryMigrationSource } from "../../apps/server/src/modules/artifact-kinds/migrations.ts";
import { integrationsBakeryMigrationSource } from "../../apps/server/src/modules/integrations/migrations.ts";
import { deliveryBakeryMigrationSource } from "../../apps/server/src/modules/delivery/migrations.ts";
import { mcpBakeryMigrationSource } from "../../apps/server/src/modules/mcp/migrations.ts";
import { knowledgeBakeryMigrationSource } from "../../apps/server/src/modules/knowledge/migrations.ts";
import { catalogBakeryMigrationSource } from "../../apps/server/src/modules/catalog/migrations.ts";
import { authBakeryMigrationSource } from "../../apps/server/src/modules/auth/migrations.ts";
import { projectsBakeryMigrationSource } from "../../apps/server/src/modules/projects/migrations.ts";
import { workBakeryMigrationSource } from "../../apps/server/src/modules/work/migrations.ts";
import process from "node:process";
import {
  rm,
  chmod,
  mkdir,
  symlink,
  link,
  rename,
  rmdir,
  mkdtemp,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("Bakery migrations follow the globally unique migration sequence", async () => {
  const current = [
    ...await loadMigrations(bakeryPlatformMigrationSource),
    ...await loadMigrations(authBakeryMigrationSource),
    ...await loadMigrations(workBakeryMigrationSource),
    ...await loadMigrations(projectsBakeryMigrationSource),
    ...await loadMigrations(agentsBakeryMigrationSource),
    ...await loadMigrations(repositoryRulesBakeryMigrationSource),
    ...await loadMigrations(artifactKindsBakeryMigrationSource),
    ...await loadMigrations(integrationsBakeryMigrationSource),
    ...await loadMigrations(deliveryBakeryMigrationSource),
    ...await loadMigrations(mcpBakeryMigrationSource),
    ...await loadMigrations(knowledgeBakeryMigrationSource),
    ...await loadMigrations(catalogBakeryMigrationSource),
  ];
  for (
    const [version, error] of [
      ["0055_skill_catalog", "SKILL_CATALOG_MIGRATION_MISSING"],
      ["0056_agent_definitions", "AGENT_DEFINITIONS_MIGRATION_MISSING"],
      [
        "0057_issue286_prepared_operations",
        "PREPARED_OPERATIONS_MIGRATION_MISSING",
      ],
      ["0058_pinned_skill_import", "PINNED_SKILL_IMPORT_MIGRATION_MISSING"],
      [
        "0059_job_agent_assignment_insert_privileges",
        "JOB_AGENT_ASSIGNMENT_INSERT_PRIVILEGES_MIGRATION_MISSING",
      ],
      ["0060_exact_budget_accounting", "EXACT_BUDGET_MIGRATION_MISSING"],
      [
        "0067_exact_budget_accounting_provenance",
        "EXACT_BUDGET_PROVENANCE_MIGRATION_MISSING",
      ],
      ["0068_collaborative_drafts", "COLLABORATIVE_DRAFTS_MIGRATION_MISSING"],
      [
        "0069_harness_session_admission",
        "HARNESS_SESSION_ADMISSION_MIGRATION_MISSING",
      ],
      ["0070_user_preferences", "USER_PREFERENCES_MIGRATION_MISSING"],
      [
        "0071_organization_default_locale_optional",
        "ORGANIZATION_DEFAULT_LOCALE_MIGRATION_MISSING",
      ],
    ] as const
  ) {
    if (!current.some((migration) => migration.version === version)) {
      throw new Error(error);
    }
  }
  const migrationNumbers = current.map(({ version }) => version.slice(0, 4));
  assertEquals(new Set(migrationNumbers).size, migrationNumbers.length);

  const currentTail = await validateMigrations(
    current.filter(({ version }) => version >= "0051"),
    MigrationOwner.Bakery,
  );
  assertEquals(
    currentTail.map(({ version }) => version),
    [
      "0051_project_secret_revoke",
      "0052_project_secret_rotation_policy",
      "0053_output_reader",
      "0054_shared_conversation_turns",
      "0055_skill_catalog",
      "0056_agent_definitions",
      "0057_issue286_prepared_operations",
      "0058_pinned_skill_import",
      "0059_job_agent_assignment_insert_privileges",
      "0060_exact_budget_accounting",
      "0061_exact_budget_accounting_reconciliation",
      "0062_exact_budget_accounting_privileges",
      "0063_exact_budget_accounting_historical_readback",
      "0064_exact_budget_accounting_provider_authority",
      "0065_exact_budget_accounting_release_evidence",
      "0066_exact_budget_accounting_release_evidence_attempt",
      "0067_exact_budget_accounting_provenance",
      "0068_collaborative_drafts",
      "0069_harness_session_admission",
      "0070_user_preferences",
      "0071_organization_default_locale_optional",
      "0072_oauth_grant_revocations",
      "0073_oauth_grant_activity",
      "0074_artifact_retention",
      "0075_artifact_comments",
      "0076_output_transcript_archive",
      "0077_installation_settings",
      "0078_permission_roles",
      "0079_audit_events_installation_scope",
      "0080_set_installation_license_function",
      "0081_access_tokens",
      "0085_access_bindings",
      "0090_audit_retention",
      "0095_scim_connections",
      "0100_organization_roles",
      "0105_organization_sso_settings",
      "0106_conversation_turn_runtime",
      "0110_questions",
      "0111_worker_adapter_capabilities",
      "0115_plan_revisions_approvals",
      "0120_coordination_plans",
      "0121_task_repositories_update_grant",
      "0122_output_transcript_finalization",
      "0123_provider_call_attempt_attribution",
      "0124_issue59_machine_readiness",
      "0125_coordinator_turn_jobs",
      "0126_workflow_drafts",
      "0127_external_effects",
      "0128_organization_repository_rule_versions",
      "0129_integration_app_registrations",
      "0130_integration_auth_attempts",
      "0131_integration_installations",
      "0132_integration_connections",
      "0133_integration_auth_attempt_callbacks",
      "0134_integration_resources",
      "0135_integration_reconnect_and_effect_keys",
      "0136_integration_app_registration_updates",
      "0137_integration_resources_selected_unique",
      "0138_integration_discoveries",
      "0139_skill_storage_settings",
      "0140_artifact_preview_grants",
      "0141_coordination_plan_origin",
      "0142_check_runs",
      "0143_github_intake",
      "0145_ticket_admission",
      "0146_drop_installation_license",
      "0147_review_cycles",
      "0148_workflow_version_compiler_pin",
      "0149_external_identity_links",
      "0150_principal_creator",
      "0151_domain_event_traceparent",
      "0153_slack_identity_attempts",
      "0154_run_step_dispatch",
      "0155_integration_grants",
      "0156_automations",
      "0157_integration_app_bot_user",
      "0158_automation_targets",
      "0159_provider_binding_route_grant",
      "0160_pull_request_run",
      "0161_artifact_draft_publications",
      "0162_artifact_draft_suggestions",
      "0163_pull_request_merge_attempts",
      "0164_merge_entries",
      "0165_run_input_pins",
      "0166_blobs",
      "0167_session_operation_credentials",
      "0168_session_operation_refusals",
      "0169_session_operation_credential_lease",
      "0170_artifact_version_blobs",
      "0171_artifact_kinds",
      "0172_work_type_is_an_organization_label",
      "0173_notifications",
      "0174_decisions_ledger",
      "0175_workflow_origin_provenance",
      "0176_artifact_draft_comments",
      "0177_artifact_draft_comment_publications",
      "0178_artifact_draft_references",
      "0179_workflow_copy_lineage",
      "0180_mcp_servers_and_connections",
      "0181_mcp_capability_snapshots_and_bindings",
      "0182_memory_entries_and_revisions",
      "0183_unlisted_definitions_and_definition_proposals",
      "0184_inbox_signal_and_read_batches",
      "0185_event_export",
      "0186_definition_publish_grants_and_proposal_supersession",
      "0187_human_approval_owner_waits_and_outcomes",
      "0189_project_scope_profiles",
      "0190_memory_one_active_entry_per_topic",
      "0191_delivery_identity_per_attempt",
      "0193_plugin_packages_and_versions",
      "0196_workflow_stop_step_grant",
      "0198_domain_event_run_requested_lookup",
      "0200_plugin_installs_grants_and_state",
      "0203_provider_routes_and_incidents",
      "0205_ticket_routing",
      "0206_provider_neutral_ticket_sources",
      "0213_run_step_notes",
      "0217_workflow_version_starts",
      "0218_plugin_bundle_retention",
      "0220_provider_route_commands",
      "0228_provider_probe_writers",
      "0230_route_continuations",
      "0231_agent_power_grants",
      "0232_storage_entries",
      "0233_notification_dedupe_indexes",
      "0234_job_restart_privileges",
      "0235_run_spawned_by",
      "0239_mentions_and_conversation_access",
      "0240_password_reset_links",
      "0243_organization_groups",
      "0244_installation_email_settings",
      "0246_person_requests",
      "0247_run_access_grants",
      "0249_storage_working_areas",
      "0250_storage_purge_requests",
      "0253_artifact_kind_binding",
      "0254_blob_upload_session_blob_fk",
      "0255_private_skills",
      "0256_workflow_skill_slots",
      "0258_plugin_update_failure",
      "0259_merge_entry_blocked_reason",
      "0260_desktop_sign_in_requests",
      "0261_mcp_connection_management",
      "0263_agent_file_grants",
      "0264_run_power_grants",
      "0265_route_continuation_admission",
      "0266_integration_client_credentials",
      "0267_blob_probes",
      "0268_skill_copy_lineage",
      "0269_pull_request_lifecycle",
      "0270_private_previews",
      "0271_telemetry_destinations",
      "0274_evaluation_batches",
      "0276_skill_drafts",
      "0277_backups",
      "0278_probe_runner",
      "0279_batches",
      "0282_artifact_extracts",
      "0285_step_write_set",
      "0286_step_write_limits",
      "0287_step_read_set",
      "0288_alert_channels",
      "0289_alert_rules",
      "0290_attempt_traceparent",
      "0291_handoff_manifests",
      "0292_handoff_continuations",
      "0293_backup_settings",
      "0294_installation_maintenance",
      "0295_backup_cutoffs",
      "0297_draft_compaction",
      "0298_draft_epoch_rollover",
      "0299_telemetry_destination_provider",
      "0300_version_provenance",
      "0301_backup_drills",
      "0302_installation_restores",
      "0304_pull_request_line_counts",
      "0305_installation_restore_steps",
      "0306_desktop_handoffs",
      "0307_artifact_access_grants",
      "0308_backup_point_in_time",
      "0309_worker_maintenance_operations",
      "0310_worker_maintenance_receipts",
      "0311_worker_link_codes",
      "0312_plugin_install_snapshots",
      "0313_worker_host_retirement",
      "0316_evaluation_batch_pin_digest",
      "0319_installation_update_policy",
      "0320_plugin_authoring_runs",
      "0321_skill_import_scope_and_version_label",
      "0323_deployments",
      "0325_job_context_inputs",
      "0328_tasks_foreign_key_indexes",
      "0330_repair_allowances",
      "0331_workflow_start_firings",
      "0332_run_environment",
      "0333_agent_ask_audiences",
      "0334_audit_events_resource_index",
      "0338_capability_bindings_app_grants",
      "0339_artifact_version_publication",
      "0344_capability_binding_seats",
      "0349_package_imports",
      "0350_run_placement",
      "0351_usage_records_kind",
      "0352_deployments_rollback_failed",
      "0353_handoff_continuation_fresh_reason",
      "0355_storage_connections",
      "0356_folder_grants",
      "0359_run_power_grant_targets",
      "0360_human_approval_app_grants",
      "0362_skill_use_grants_carry_the_revision_digest",
      "0364_person_request_step_iteration",
      "0365_conversation_turn_retry",
      "0366_batches_carry_the_workflow",
      "0367_ticket_delivery_lookup_indexes",
      "0368_slack_installations_and_receipts",
      "0369_session_tool_feed",
      "0370_tool_call_cost_intents",
      "0371_capability_binding_async_form",
      "0372_worker_attempt_read_index",
      "0373_skill_import_identity_skips_failed",
      "0374_workflow_start_tick_dedupe",
      "0375_person_request_next_asks",
      "0376_skill_remote_source_path_scope_unique",
      "0377_person_request_deliveries",
      "0378_delivery_principals",
      "0379_audit_events_run_end_index",
      "0380_slack_installations_reclaim",
      "0381_person_request_asking_session",
      "0382_tasks_without_application",
      "0383_connection_granted_scope_names",
      "0384_slack_installations_connected_at",
      "0386_job_attempt_claim_capabilities",
      "0387_model_provider_account_owner",
      "0388_worker_component_agent_detection",
      "0389_worker_agent_settings",
      "0390_worker_component_agent_source_features",
      "0391_worker_provider_bindings_unique_per_account",
      "0392_integration_app_registration_public",
      "0393_memory_suggestions",
      "0394_slack_interaction_receipts",
      "0395_slack_outbound_messages",
      "0396_workflow_edit_proposals",
      "0397_update_checkpoints",
      "0398_worker_provider_binding_change_history",
      "0399_workflow_draft_revisions",
      "0400_deployments_merge_attempt",
      "0401_evaluation_batch_run",
      "0402_workflow_draft_origin",
      "0403_coding_agent_releases",
      "0404_worker_maintenance_trigger",
      "0405_acp_registry_agents",
      "0406_workspace_revisions",
      "0407_organization_agent_defaults",
      "0408_neutral_revision_columns",
      "0409_event_subscription_admin",
      "0412_installation_scope_approvals",
      "0413_storage_snapshot_files",
      "0414_conversation_turn_opened_workflow_drafts",
      "0416_agent_refusal_index",
      "0418_sandbox_providers",
      "0419_run_input_folders",
      "0420_artifact_kind_binding_grant",
      "0421_task_targets",
      "0422_run_input_folder_files_index",
      "0423_run_seat_wait",
      "0424_output_finalization_without_application",
      "0425_probe_request_reopen_grant",
      "0426_agent_session_lifecycle_grant",
      "0427_notification_run_stopped_unique",
      "0428_seat_memory_entries",
      "0429_seat_memory_retired_by",
      "0430_workflow_run_parent_step",
      "0431_run_step_retire_grant",
      "0432_task_references",
      "0433_task_reference_without_file",
      "0434_worker_version_and_update",
      "0435_attempt_preview_tunnel",
      "0436_repository_check_hosts",
      "0437_task_mcp_use_grants",
      "0438_repository_preview_commands",
      "0439_notification_read_many_undo",
      "0440_storage_folder_totals",
      "0441_preview_starts",
      "0442_api_token_registration",
      "0443_organization_spend_settings",
      "0444_optional_spend_references",
      "0445_side_chat_conversations",
      "0446_probe_thumbnails",
      "0447_probe_video_posters",
      "0448_preview_start_kinds",
      "0449_answering_agent_default",
      "0450_organization_account_switching_rules",
      "0451_account_switching_decisions",
      "0452_label_rules",
      "0453_label_rule_item_states",
      "0454_repository_base_refreshes",
      "0455_workflow_start_deliveries",
      "0456_run_step_dispatch_update_grant",
      "0457_job_attempt_claim_actions",
      "0458_pull_request_run_update_grant",
      "0460_approval_plan_version",
      "0461_approval_plan_version_insert_grant",
      "0462_audit_events_run_end_reasons_index",
      "0463_worker_enrollment_startup_failure",
      "0464_check_runs_base_test_run",
      "0465_run_step_note_deliveries_per_job",
      "0466_task_column_visits",
      "0467_automation_trigger_deliveries",
      "0469_workflow_documents",
      "0470_batches_name_their_issues",
      "0471_pull_request_head_branch",
      "0472_task_chat_model",
      "0473_message_reasoning",
      "0474_turn_work_records",
      "0475_provider_route_quota_block",
      "0477_question_step_key",
      "0478_pull_request_review_posts",
      "0479_run_step_replies",
      "0480_audit_events_unfinished_branch_index",
      "0481_job_attempt_renewal_deadlines",
      "0482_provider_sign_in_relay",
      "0483_model_fallback",
    ],
  );
});

test("a ledger at migration 0055 rejects a newly introduced 0052", () => {
  assertThrows(
    () =>
      assertMigrationAppendOrder(
        "0052_agent_definitions",
        "0055_skill_catalog",
      ),
    Error,
    "MIGRATION_ORDER_VIOLATION:0052_agent_definitions",
  );
  assertMigrationAppendOrder(
    "0055_skill_catalog",
    "0054_shared_conversation_turns",
  );
});

test("only the reviewed late-landed migrations may apply below the ledger head", () => {
  for (const version of LATE_LANDED_MIGRATIONS) {
    assertMigrationAppendOrder(version, "0420_artifact_kind_binding_grant");
  }
  assertThrows(
    () =>
      assertMigrationAppendOrder(
        "0395_another_late_change",
        "0396_workflow_edit_proposals",
      ),
    Error,
    "MIGRATION_ORDER_VIOLATION:0395_another_late_change",
  );
});

test("duplicate catalog migration names remain invalid", async () => {
  const sql = "select 1;\n";
  const migration = {
    owner: MigrationOwner.Bakery,
    version: "0055_skill_catalog",
    sql,
    checksum: await checksumSql(sql),
  };
  await assertRejects(
    () => validateMigrations([migration, migration], MigrationOwner.Bakery),
    Error,
    "MIGRATION_NAME_INVALID",
  );
});

async function digest(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string"
    ? new TextEncoder().encode(value)
    : value;
  const result = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes).buffer as ArrayBuffer,
  );
  return Array.from(
    new Uint8Array(result),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

test("local skill validation canonicalizes the complete manifest and file inventory", async () => {
  const content = new TextEncoder().encode("hello\\n");
  const fileSha256 = await digest(content);
  const manifest = {
    files: [{
      isExecutable: false,
      mediaType: "text/plain",
      path: "SKILL.md",
      sha256: fileSha256,
      sizeBytes: content.byteLength,
    }],
    license: "MIT",
    schemaVersion: 1,
    entryPath: "SKILL.md",
  };
  const canonical = canonicalJson(manifest);
  const input: LocalSkillVersionInput = {
    id: "22222222-2222-4222-8222-222222222222",
    revision: 1,
    digest: await digest(canonical),
    entryPath: "SKILL.md",
    manifest,
    files: [{
      path: "SKILL.md",
      mediaType: "text/plain",
      isExecutable: false,
      contentBase64: btoa(String.fromCharCode(...content)),
    }],
  };
  const validated = await validateLocalSkillVersion(input);
  assertEquals(validated.digest, input.digest);
  assertEquals(validated.files[0].sha256, fileSha256);
  assertEquals(validated.files[0].sizeBytes, content.byteLength);
  await assertRejects(
    () =>
      validateLocalSkillVersion({
        ...input,
        files: [{ ...input.files[0], contentBase64: "aA== " }],
      }),
    Error,
    "SKILL_UPLOAD_INVALID:BASE64",
  );
  await assertRejects(
    () =>
      validateLocalSkillVersion({
        ...input,
        files: [{ ...input.files[0], path: "scripts/../SKILL.md" }],
      }),
    Error,
    "SKILL_UPLOAD_INVALID:PATH_UNSAFE",
  );
});

function encodeBase64(bytes: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(result);
}

type UploadFile = Readonly<{
  path: string;
  content: Uint8Array;
  mediaType?: string;
  isExecutable?: boolean;
}>;

type TestManifestFile = {
  [key: string]: string | number | boolean;
  path: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  isExecutable: boolean;
};

type TestUpload = Omit<LocalSkillVersionInput, "manifest"> & {
  manifest: {
    schemaVersion: number;
    license: string;
    entryPath: string;
    files: TestManifestFile[];
    [key: string]: JsonValue;
  };
};

async function validUpload(
  files: readonly UploadFile[],
  manifestExtra: Record<string, JsonValue> = {},
): Promise<TestUpload> {
  const manifestFiles = await Promise.all(files.map(async (file) => ({
    path: file.path,
    mediaType: file.mediaType ?? "text/plain",
    sizeBytes: file.content.byteLength,
    sha256: await digest(file.content),
    isExecutable: file.isExecutable ?? false,
  })));
  const entryPath = files[0]?.path ?? "SKILL.md";
  const manifest: TestUpload["manifest"] = {
    schemaVersion: 1,
    license: "MIT",
    entryPath,
    files: manifestFiles,
    ...manifestExtra,
  };
  return {
    id: "22222222-2222-4222-8222-222222222222",
    revision: 1,
    digest: await digest(canonicalJson(manifest)),
    entryPath,
    manifest,
    files: files.map((file) => ({
      path: file.path,
      mediaType: file.mediaType ?? "text/plain",
      isExecutable: file.isExecutable ?? false,
      contentBase64: encodeBase64(file.content),
    })),
  };
}

async function assertUploadInvalid(
  input: LocalSkillVersionInput,
  code: string,
): Promise<void> {
  await assertRejects(
    () => validateLocalSkillVersion(input),
    Error,
    `SKILL_UPLOAD_INVALID:${code}`,
  );
}

test("local skill validation rejects path, inventory, digest, media, and executable counterexamples", async () => {
  const content = new TextEncoder().encode("same bytes");
  const baseline = await validUpload([
    { path: "SKILL.md", content },
    { path: "references/guide.md", content },
  ]);
  const accepted = await validateLocalSkillVersion(baseline);
  assertEquals(accepted.files.length, 2);
  assertEquals(accepted.files[0].sha256, accepted.files[1].sha256);

  for (
    const path of [
      "/SKILL.md",
      "folder\\SKILL.md",
      "folder\0SKILL.md",
      "folder//SKILL.md",
      "folder/./SKILL.md",
      "folder/../SKILL.md",
      `${"a".repeat(MAX_PATH_LENGTH + 1)}.md`,
    ]
  ) {
    const candidate = structuredClone(baseline);
    candidate.files[0].path = path;
    await assertUploadInvalid(
      candidate,
      path.length > MAX_PATH_LENGTH ? "PATH_BOUNDS" : "PATH_UNSAFE",
    );
  }

  for (
    const paths of [
      ["A.md", "a.md"],
      ["\u00e9.md", "e\u0301.md"],
      ["ς.md", "σ.md"],
      ["ß.md", "ss.md"],
      ["ﬃ.md", "ffi.md"],
    ]
  ) {
    const candidate = await validUpload(paths.map((path) => ({
      path,
      content,
    })));
    await assertUploadInvalid(candidate, "PATH_COLLISION");
  }

  const nonColliding = await validUpload([
    { path: "ssy.md", content },
    { path: "ßx.md", content },
    { path: "ς.md", content },
    { path: "σx.md", content },
  ]);
  assertEquals((await validateLocalSkillVersion(nonColliding)).files.length, 4);

  const missingEntry = structuredClone(baseline);
  missingEntry.entryPath = "missing.md";
  await assertUploadInvalid(missingEntry, "ENTRY_PATH");

  const inventoryMismatch = structuredClone(baseline);
  inventoryMismatch.files[1].path = "references/other.md";
  await assertUploadInvalid(inventoryMismatch, "MANIFEST_FILES");

  const mediaMismatch = structuredClone(baseline);
  mediaMismatch.files[0].mediaType = "text/markdown";
  await assertUploadInvalid(mediaMismatch, "MEDIA_TYPE");

  const executableMismatch = structuredClone(baseline);
  executableMismatch.files[0].isExecutable = true;
  await assertUploadInvalid(executableMismatch, "EXECUTABLE_POLICY");

  const executableMedia = await validUpload([{
    path: "image.png",
    content,
    mediaType: "image/png",
    isExecutable: true,
  }]);
  await assertUploadInvalid(executableMedia, "EXECUTABLE_MEDIA");

  const sizeMismatch = structuredClone(baseline);
  (sizeMismatch.manifest.files as Array<{ sizeBytes: number }>)[0].sizeBytes++;
  await assertUploadInvalid(sizeMismatch, "FILE_SIZE");

  const hashMismatch = structuredClone(baseline);
  (hashMismatch.manifest.files as Array<{ sha256: string }>)[0].sha256 = "f"
    .repeat(64);
  await assertUploadInvalid(hashMismatch, "FILE_HASH");

  const digestMismatch = structuredClone(baseline);
  digestMismatch.digest = "f".repeat(64);
  await assertUploadInvalid(digestMismatch, "MANIFEST_DIGEST");

  const invalidSchema = structuredClone(baseline);
  invalidSchema.manifest.schemaVersion = 2;
  await assertUploadInvalid(invalidSchema, "MANIFEST_SCHEMA");

  const invalidLicense = structuredClone(baseline);
  invalidLicense.manifest.license = "MIT\n";
  await assertUploadInvalid(invalidLicense, "LICENSE");
});

test("local skill validation rejects direct count, decoded-byte, and manifest bounds", async () => {
  const content = new Uint8Array();
  const tooMany = await validUpload(
    Array.from({ length: MAX_UPLOAD_FILES + 1 }, (_, index) => ({
      path: `files/${index}.txt`,
      content,
    })),
  );
  await assertUploadInvalid(tooMany, "MANIFEST_FILES");

  const tooManyUploads = await validUpload([{
    path: "SKILL.md",
    content,
  }]);
  tooManyUploads.files = Array.from(
    { length: MAX_UPLOAD_FILES + 1 },
    () => ({ ...tooManyUploads.files[0] }),
  );
  await assertUploadInvalid(tooManyUploads, "FILE_COUNT");

  const tooLarge = await validUpload([{
    path: "SKILL.md",
    content,
  }]);
  tooLarge.files[0].contentBase64 = "A".repeat(
    4 * Math.ceil((MAX_DECODED_FILE_BYTES + 1) / 3),
  );
  tooLarge.manifest.files[0].sizeBytes = MAX_DECODED_FILE_BYTES + 1;
  await assertUploadInvalid(tooLarge, "FILE_BYTES");

  const oversizedManifest = await validUpload(
    [{ path: "SKILL.md", content }],
    { notes: "x".repeat(MAX_MANIFEST_BYTES) },
  );
  await assertUploadInvalid(oversizedManifest, "MANIFEST_BYTES");
});

test("local skill identity is deterministic UUIDv8 with exact retry keys", async () => {
  const options = {
    organizationId: "11111111-1111-4111-8111-111111111111",
    skillId: "22222222-2222-4222-8222-222222222222",
    revision: 1,
    digest: "a".repeat(64),
  };
  assertEquals(
    await deriveSkillVersionId(options),
    "2f90d00e-f21a-88fa-933c-2eaa22105692",
  );
  const identity = await deriveSkillPublicationIdentity({
    ...options,
    fileDigests: ["b".repeat(64)],
  });
  assertEquals(identity.objectKeys, [
    skillObjectKey(options.organizationId, identity.versionId, "b".repeat(64)),
  ]);
  assertEquals(identity.versionId, await deriveSkillVersionId(options));
  assertStringIncludes(identity.versionId, "-8");
});

function storeKey(sha256: string): string {
  return skillObjectKey(
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    sha256,
  );
}

test("local skill file store handles same-key retries, mismatch, and concurrent writers", async () => {
  if (process.platform !== "linux") return;
  const root = await mkdtemp(join(tmpdir(), "bakery-skill-store-"));
  const store = new SkillFileStore(root);
  const content = new TextEncoder().encode("immutable");
  const fileSha256 = await digest(content);
  const key = storeKey(fileSha256);
  try {
    await Promise.all(
      Array.from(
        { length: 8 },
        () => store.putIfAbsent(key, content, fileSha256),
      ),
    );
    await store.putIfAbsent(key, content, fileSha256);
    assertEquals(
      await store.read(key, fileSha256, content.byteLength),
      content,
    );
    const mismatch = new TextEncoder().encode("different");
    const mismatchSha256 = await digest(mismatch);
    await assertRejects(
      () => store.putIfAbsent(key, mismatch, mismatchSha256),
      SkillFileStoreError,
      "SKILL_CONTENT_INTEGRITY_FAILED",
    );
    await assertRejects(
      () => store.read(key, "f".repeat(64), content.byteLength),
      SkillFileStoreError,
      "SKILL_CONTENT_INTEGRITY_FAILED",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("local skill file store rejects symlinks, non-files, unsafe modes, owners, and hard links", async () => {
  if (process.platform !== "linux") return;
  const root = await mkdtemp(join(tmpdir(), "bakery-skill-store-"));
  const store = new SkillFileStore(root);
  const content = new TextEncoder().encode("immutable");
  const fileSha256 = await digest(content);
  const key = storeKey(fileSha256);
  const path = `${root}/${key}`;
  try {
    await store.putIfAbsent(key, content, fileSha256);
    await chmod(path, 0o644);
    await assertRejects(
      () => store.read(key, fileSha256, content.byteLength),
      SkillFileStoreError,
      "SKILL_FILE_OBJECT_UNSAFE",
    );
    await rm(path);
    await mkdir(path, { mode: 0o700 });
    await assertRejects(
      () => store.read(key, fileSha256, content.byteLength),
      SkillFileStoreError,
      "SKILL_FILE_OBJECT_UNSAFE",
    );
    await rmdir(path);
    await symlink("/etc/passwd", path);
    await assertRejects(
      () => store.read(key, fileSha256, content.byteLength),
      SkillFileStoreError,
      "SKILL_FILE_SYMLINK",
    );
    await rm(path);
    await store.putIfAbsent(key, content, fileSha256);
    await link(path, `${path}.unknown-link`);
    await assertRejects(
      () => store.recover(key, fileSha256, content.byteLength),
      SkillFileStoreError,
      "SKILL_FILE_ORPHAN_UNSAFE",
    );
    const wrongOwner = new SkillFileStore(root, (process.getuid?.() ?? 0) + 1);
    await assertRejects(
      () => wrongOwner.initialize(),
      SkillFileStoreError,
      "SKILL_FILE_DIRECTORY_UNSAFE",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("local skill file store rejects unsafe fan-out and sampled parent replacement", async () => {
  if (process.platform !== "linux") return;
  const content = new TextEncoder().encode("immutable");
  const fileSha256 = await digest(content);
  const key = storeKey(fileSha256);

  const symlinkRoot = await mkdtemp(
    join(tmpdir(), "bakery-skill-store-symlink-"),
  );
  try {
    await symlink("/tmp", `${symlinkRoot}/organizations`);
    await assertRejects(
      () =>
        new SkillFileStore(symlinkRoot).putIfAbsent(
          key,
          content,
          fileSha256,
        ),
      SkillFileStoreError,
      "SKILL_FILE_SYMLINK",
    );
  } finally {
    await rm(symlinkRoot, { recursive: true });
  }

  const changedRoot = await mkdtemp(
    join(tmpdir(), "bakery-skill-store-parent-"),
  );
  let movedParent: string | undefined;
  try {
    const store = new SkillFileStore(changedRoot, process.getuid?.() ?? 0, {
      hooks: {
        beforeLink: async ({ parent }) => {
          movedParent = `${parent}.moved`;
          await rename(parent, movedParent);
          await mkdir(parent, { mode: 0o700 });
        },
      },
    });
    await assertRejects(
      () => store.putIfAbsent(key, content, fileSha256),
      SkillFileStoreError,
      "SKILL_FILE_PARENT_CHANGED",
    );
    assertEquals(typeof movedParent, "string");
  } finally {
    await rm(changedRoot, { recursive: true });
  }
});

test("local skill file store fails closed on unsafe roots and unsupported platforms", async () => {
  if (process.platform !== "linux") return;
  const root = await mkdtemp(join(tmpdir(), "bakery-skill-store-root-"));
  try {
    await chmod(root, 0o755);
    await assertRejects(
      () => new SkillFileStore(root).initialize(),
      SkillFileStoreError,
      "SKILL_FILE_DIRECTORY_UNSAFE",
    );
    assertThrows(
      () =>
        new SkillFileStore(root, process.getuid?.() ?? 0, {
          platform: "darwin",
        }),
      SkillFileStoreError,
      "SKILL_FILE_STORE_UNSUPPORTED",
    );
  } finally {
    await rm(root, { recursive: true });
  }
});
