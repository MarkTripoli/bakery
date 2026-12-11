import { test } from "node:test";
import "../helpers/ticket-admission/schema-integration.ts";
import "../helpers/ticket-admission/reader-integration.ts";
import "../helpers/ticket-admission/store-integration.ts";
import "../helpers/ticket-admission/admission-integration.ts";
import "../helpers/ticket-admission/guard-integration.ts";
import "../helpers/ticket-admission/recheck-integration.ts";
import "../helpers/ticket-admission/resume-integration.ts";
import "../helpers/ticket-admission/sync-integration.ts";
import "../helpers/ticket-admission/operations-integration.ts";
import "../helpers/ticket-admission/automation-integration.ts";

test("issue 82 integration lane is wired", () => {});
