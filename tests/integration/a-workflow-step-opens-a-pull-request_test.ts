import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import {
  removeSeed,
  seedTaskAndRepository,
} from "../helpers/github-intake/seed.ts";
import {
  type Fixture,
  removeRunSeed,
  type Seed,
  seedRun,
  seedViewer,
} from "../helpers/workflow-step-run-seed.ts";
import type { FakePullRequest } from "../helpers/fake-github-app.ts";
import { createOpenPullRequestStepRunner } from "../../apps/server/src/modules/delivery/open-pull-request-step.ts";
import { openPullRequestForRun } from "../../apps/server/src/modules/delivery/pull-request-registration.ts";
import { withPgTransaction } from "../../apps/server/src/platform/database.ts";
import { commitArtifactVersion } from "../../apps/server/src/modules/knowledge/persistence.ts";
import { sha256Bytes } from "../../apps/server/src/modules/knowledge/bytes.ts";
import { retryFailedStep } from "../../apps/server/src/modules/execution/step-retry.ts";

test("a delivery.open_pull_request step opens the pull request as the run's principal, once", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const step = {
      organizationId: seed.organizationId,
      runId,
      taskId: seed.taskId,
      repositoryId: seed.repositoryId,
      requestedBy: fixture.adminId,
      traceId: crypto.randomUUID().replaceAll("-", ""),
      stepKey: "deliver.open",
      iteration: 1,
      action: "delivery.open_pull_request",
      input: { headBranch: "bakery/run-branch", title: "Run changes" },
    };
    assertEquals(runner.handles("delivery.open_pull_request"), true);
    const first = await runner.run(step);
    assertEquals(first.kind, "completed", JSON.stringify(first));
    const output =
      (first as { output: { runId: string; providerNumber: number } })
        .output;
    assertEquals(output.runId, runId);
    const again = await runner.run(step);
    assertEquals(again, first);
    assertEquals(fixture.github.openedPullRequests().length, 1);

    const invalid = await runner.run({
      ...step,
      input: { title: "No branch" },
    });
    assertEquals(invalid.kind, "failed");
    const legal = await runner.run({
      ...step,
      stepKey: "deliver.open-legal",
      input: { headBranch: "fix/#123", title: "Legal name" },
    });
    assertEquals(legal.kind, "completed", JSON.stringify(legal));
    const refused = await runner.run({
      ...step,
      stepKey: "deliver.open-bad",
      input: { headBranch: "a..b", title: "Bad name" },
    });
    assertEquals(
      [refused.kind, (refused as { message?: string }).message],
      ["failed", "branch_name_invalid"],
    );

    const viewerId = await seedViewer(fixture, seed.organizationId);
    const opened = fixture.github.openedPullRequests().length;
    const unpermitted = await runner.run({
      ...step,
      stepKey: "deliver.open-viewer",
      requestedBy: viewerId,
      input: { headBranch: "bakery/viewer-branch", title: "Viewer" },
    });
    assertEquals(
      [unpermitted.kind, (unpermitted as { code?: string }).code],
      ["failed", "AUTH_FORBIDDEN"],
    );
    assertEquals(fixture.github.openedPullRequests().length, opened);

    fixture.github.failNext("pulls", "server_error", 4);
    const outage = await runner.run({
      ...step,
      stepKey: "deliver.open-outage",
      input: { headBranch: "bakery/outage-branch", title: "Outage" },
    });
    assertEquals(outage.kind, "pending", JSON.stringify(outage));
    assertEquals(fixture.github.openedPullRequests().length, opened);
  } finally {
    if (seed) {
      for (
        const table of [
          "pull_requests",
          "workflow_runs",
          "workflow_versions",
          "workflow_definitions",
        ]
      ) {
        await fixture.pgDatabase.query(
          `delete from bakery.${table} where organization_id = $1`,
          [seed.organizationId],
        );
      }
      await fixture.pgDatabase.query(
        "update bakery.repositories set active_profile_id = null where organization_id = $1",
        [seed.organizationId],
      );
      await fixture.pgDatabase.query(
        "delete from bakery.repository_profiles where organization_id = $1",
        [seed.organizationId],
      );
      const viewers = await fixture.pgDatabase.query<
        { principal_id: string; provider_user_id: string }
      >(
        `delete from bakery.organization_memberships membership
          using bakery.principals principal
          where membership.organization_id = $1 and membership.role = 'viewer'
            and principal.id = membership.principal_id
          returning membership.principal_id, principal.provider_user_id`,
        [seed.organizationId],
      );
      for (const viewer of viewers.rows) {
        await fixture.pgDatabase.query(
          "delete from bakery.principals where id = $1",
          [viewer.principal_id],
        );
        await fixture.pgDatabase.query(
          'delete from public."user" where id = $1',
          [viewer.provider_user_id],
        );
      }
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

const JUDGED_HEAD = "0123456789abcdef0123456789abcdef01234567";
const OTHER_HEAD = "fedcba9876543210fedcba9876543210fedcba98";

async function seedDocument(
  fixture: Fixture,
  seed: Seed,
  runId: string,
  judged: {
    name: string;
    subjectHeadSha: string;
    verdict: string;
    taskId?: string;
  },
): Promise<{ artifactId: string; versionId: string; sha256: string }> {
  const content = new TextEncoder().encode(`Verdict: ${judged.verdict}`);
  const digest = await crypto.subtle.digest("SHA-256", content);
  const sha256 = Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const artifactId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type,
       name)
     values ($1, $2, $3, 'other', $4)`,
    [
      artifactId,
      seed.organizationId,
      judged.taskId ?? seed.taskId,
      judged.name,
    ],
  );
  const inserted = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, subject_revision, metadata, content,
       sha256, size_bytes, media_type, run_id, publication_status)
     values ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, 'text/markdown', $10,
       'current')
     returning id`,
    [
      seed.organizationId,
      artifactId,
      judged.taskId ?? seed.taskId,
      fixture.adminId,
      judged.subjectHeadSha,
      JSON.stringify({ immutable: true, documentVerdict: judged.verdict }),
      content,
      sha256,
      content.byteLength,
      runId,
    ],
  );
  return { artifactId, versionId: inserted.rows[0]!.id, sha256 };
}

test("a delivery.open_pull_request step opens nothing until its evidence is current and shows the facts it names", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const current = await seedDocument(fixture, seed, runId, {
      name: "verification-current",
      subjectHeadSha: JUDGED_HEAD,
      verdict: "approve",
    });
    const stale = await seedDocument(fixture, seed, runId, {
      name: "verification-stale",
      subjectHeadSha: OTHER_HEAD,
      verdict: "approve",
    });
    const changes = await seedDocument(fixture, seed, runId, {
      name: "verification-changes",
      subjectHeadSha: JUDGED_HEAD,
      verdict: "changes",
    });
    const refused = await seedDocument(fixture, seed, runId, {
      name: "verification-refused",
      subjectHeadSha: JUDGED_HEAD,
      verdict: "approve",
    });
    await fixture.pgDatabase.query(
      "update bakery.artifact_versions set publication_status = 'refused' where id = $1",
      [refused.versionId],
    );
    const otherTaskId = crypto.randomUUID();
    const seededTask = await fixture.pgDatabase.query<
      { application_id: string; conversation_id: string }
    >(
      "select application_id, conversation_id from bakery.tasks where id = $1",
      [seed.taskId],
    );
    await fixture.pgDatabase.query(
      `insert into bakery.tasks (
         id, organization_id, application_id, repository_id, conversation_id,
         title, task_type, created_by
       ) values ($1, $2, $3, $4, $5, 'Other task', 'feature', $6)`,
      [
        otherTaskId,
        seed.organizationId,
        seededTask.rows[0]!.application_id,
        seed.repositoryId,
        seededTask.rows[0]!.conversation_id,
        fixture.adminId,
      ],
    );
    const elsewhere = await seedDocument(fixture, seed, runId, {
      name: "verification-elsewhere",
      subjectHeadSha: JUDGED_HEAD,
      verdict: "approve",
      taskId: otherTaskId,
    });
    const attempt = (stepKey: string, evidence: unknown[], headSha?: string) =>
      runner.run({
        organizationId: seed!.organizationId,
        runId,
        taskId: seed!.taskId,
        repositoryId: seed!.repositoryId,
        requestedBy: fixture.adminId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey,
        iteration: 1,
        action: "delivery.open_pull_request",
        input: {
          headBranch: `bakery/${stepKey}`,
          title: stepKey,
          ...(headSha === undefined ? {} : { headSha }),
          evidence,
          evidenceFacts: ["status=approve"],
        },
      });
    const refusal = (result: Awaited<ReturnType<typeof attempt>>) => [
      result.kind,
      (result as { code?: string }).code,
      (result as { message?: string }).message,
    ];

    assertEquals(
      refusal(await attempt("gate-stale", [stale], JUDGED_HEAD)),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        `evidence_stale:${stale.versionId}`,
      ],
    );
    assertEquals(
      refusal(await attempt("gate-changes", [changes], JUDGED_HEAD)),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        `evidence_fact_unmet:${changes.versionId}:status`,
      ],
    );
    assertEquals(
      refusal(await attempt("gate-unnamed-head", [current])),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        "The step lists evidence but names no headSha to hold it to.",
      ],
    );
    assertEquals(
      refusal(
        await attempt(
          "gate-forged",
          [{ ...current, sha256: "0".repeat(64) }],
          JUDGED_HEAD,
        ),
      ),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        `evidence_unknown:${current.versionId}`,
      ],
    );
    assertEquals(
      refusal(await attempt("gate-not-current", [refused], JUDGED_HEAD)),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        `evidence_not_current:${refused.versionId}`,
      ],
    );
    assertEquals(
      refusal(await attempt("gate-other-task", [elsewhere], JUDGED_HEAD)),
      [
        "failed",
        "PUBLICATION_GATE_REFUSED",
        `evidence_unknown:${elsewhere.versionId}`,
      ],
    );
    assertEquals(fixture.github.openedPullRequests().length, 0);

    const opened = await attempt("gate-current", [current], JUDGED_HEAD);
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    assertEquals(fixture.github.openedPullRequests().length, 1);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await fixture.pgDatabase.query(
        "delete from bakery.tasks where organization_id = $1 and title = 'Other task'",
        [seed.organizationId],
      );
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

async function seedMarkdown(
  fixture: Fixture,
  seed: Seed,
  runId: string,
  document: { name: string; text: string; mediaType: string },
): Promise<{ artifactId: string; versionId: string; sha256: string }> {
  const content = new TextEncoder().encode(document.text);
  const digest = await crypto.subtle.digest("SHA-256", content);
  const sha256 = Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const artifactId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id, artifact_type,
       name)
     values ($1, $2, $3, 'other', $4)`,
    [artifactId, seed.organizationId, seed.taskId, document.name],
  );
  const inserted = await fixture.pgDatabase.query<{ id: string }>(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, metadata, content, sha256, size_bytes,
       media_type, run_id, publication_status)
     values ($1, $2, $3, 1, $4, '{"immutable":true}', $5, $6, $7, $8, $9,
       'current')
     returning id`,
    [
      seed.organizationId,
      artifactId,
      seed.taskId,
      fixture.adminId,
      content,
      sha256,
      content.byteLength,
      document.mediaType,
      runId,
    ],
  );
  return { artifactId, versionId: inserted.rows[0]!.id, sha256 };
}

test("a delivery.open_pull_request step opens the pull request from a description document, as a draft, and checks GitHub kept the text", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const body = [
      "Ticket: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Task: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Walkthrough: not requested",
      "",
      "## Purpose",
      "",
      "The retry now waits.",
      "",
      "## Risk",
      "",
      "Level: Low",
      "",
      "- A retry starts later; revert the commit to roll back.",
      "",
      "## Special things to note",
      "",
      "- None.",
      "",
      "## Change outline",
      "",
      "No structural change: the retry reads one more delay from its input.",
      "",
      "## Decisions",
      "",
      "- None.",
      "",
      "## Evidence @ abcdef1",
      "",
      "- tests/unit/retry_test.ts proves the retry waits.",
      "",
      "## Verification",
      "",
      "- [ ] Backend verified (reviewer): contracts and errors behave as described.",
      "- [ ] UI verified (design-ux): no visible change.",
      "- [ ] Implementation clean (reviewer): follows existing patterns.",
      "- [ ] Tests cover the change (qa): new behavior has tests.",
      "",
    ].join("\n");
    const text = `Title: fix(retry): wait before retrying\n\n${body}`;
    const description = await seedMarkdown(fixture, seed, runId, {
      name: "pr-description",
      text,
      mediaType: "text/markdown",
    });
    const picture = await seedMarkdown(fixture, seed, runId, {
      name: "pr-picture",
      text: "not text",
      mediaType: "image/png",
    });
    const blank = await seedMarkdown(fixture, seed, runId, {
      name: "pr-blank",
      text: "  \n",
      mediaType: "text/markdown",
    });
    const withdrawn = await seedMarkdown(fixture, seed, runId, {
      name: "pr-withdrawn",
      text,
      mediaType: "text/markdown",
    });
    await fixture.pgDatabase.query(
      "update bakery.artifact_versions set publication_status = 'refused' where id = $1",
      [withdrawn.versionId],
    );
    const attempt = (stepKey: string, input: Record<string, unknown>) =>
      runner.run({
        organizationId: seed!.organizationId,
        runId,
        taskId: seed!.taskId,
        repositoryId: seed!.repositoryId,
        requestedBy: fixture.adminId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey,
        iteration: 1,
        action: "delivery.open_pull_request",
        input: {
          headBranch: `bakery/${stepKey}`,
          ...(Object.hasOwn(input, "description") ? {} : { title: stepKey }),
          ...input,
        },
      });
    const refusal = (result: Awaited<ReturnType<typeof attempt>>) => [
      result.kind,
      (result as { code?: string }).code,
      (result as { message?: string }).message,
    ];

    assertEquals(
      refusal(
        await attempt("desc-forged", {
          description: { ...description, sha256: "0".repeat(64) },
        }),
      ),
      ["failed", "PULL_REQUEST_DESCRIPTION_REFUSED", "description_unknown"],
    );
    assertEquals(
      refusal(await attempt("desc-picture", { description: picture })),
      ["failed", "PULL_REQUEST_DESCRIPTION_REFUSED", "description_not_text"],
    );
    assertEquals(
      refusal(await attempt("desc-blank", { description: blank })),
      ["failed", "PULL_REQUEST_DESCRIPTION_REFUSED", "description_blank"],
    );
    assertEquals(
      refusal(await attempt("desc-withdrawn", { description: withdrawn })),
      ["failed", "PULL_REQUEST_DESCRIPTION_REFUSED", "description_not_current"],
    );
    assertEquals(
      refusal(await attempt("desc-both", { description, body: "Other" })),
      [
        "failed",
        "PULL_REQUEST_DESCRIPTION_REFUSED",
        "description_and_body_both_given",
      ],
    );
    const claimed = await seedMarkdown(fixture, seed, runId, {
      name: "pr-claimed",
      text: text.replace(
        "- tests/unit/retry_test.ts proves the retry waits.",
        "- Required checks passed.",
      ),
      mediaType: "text/markdown",
    });
    const claimedRefusal = refusal(
      await attempt("desc-claimed", { description: claimed }),
    );
    assertEquals(claimedRefusal.slice(0, 2), [
      "failed",
      "PULL_REQUEST_DESCRIPTION_REFUSED",
    ]);
    assertEquals(
      String(claimedRefusal[2]).startsWith(
        "description_claims_pass_without_result:",
      ),
      true,
    );
    const chatter = await seedMarkdown(fixture, seed, runId, {
      name: "pr-chatter",
      text: "Here is the description:\n\n```markdown\n" + body + "```\n",
      mediaType: "text/markdown",
    });
    const chatterRefusal = refusal(
      await attempt("desc-chatter", { description: chatter }),
    );
    assertEquals(chatterRefusal.slice(0, 2), [
      "failed",
      "PULL_REQUEST_DESCRIPTION_REFUSED",
    ]);
    assertEquals(
      String(chatterRefusal[2]).startsWith(
        "description_title_missing: The pull request description has no title line.",
      ),
      true,
    );
    assertEquals(
      refusal(
        await attempt("desc-titled", { description, title: "Other title" }),
      ),
      [
        "failed",
        "PULL_REQUEST_DESCRIPTION_REFUSED",
        "description_and_title_both_given",
      ],
    );
    assertEquals(fixture.github.openedPullRequests().length, 0);

    fixture.github.rewriteOpenedBodies((body) => `${body}\nEdited elsewhere`);
    assertEquals(
      refusal(await attempt("desc-mismatch", { description })),
      ["failed", "PULL_REQUEST_BODY_MISMATCH", "pull_request_body_mismatch"],
    );
    fixture.github.rewriteOpenedBodies(null);
    const mismatched = fixture.github.openedPullRequests().length;
    assertEquals(mismatched, 1);

    const opened = await attempt("desc-draft", { description, draft: true });
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    const requests = fixture.github.openedPullRequests();
    assertEquals(requests.length, mismatched + 1);
    assertEquals(requests[mismatched]!.body, body);
    assertEquals(
      requests[mismatched]!.title,
      "fix(retry): wait before retrying",
    );
    assertEquals(requests[mismatched]!.draft, true);

    const plain = await attempt("desc-plain", {});
    assertEquals(plain.kind, "completed", JSON.stringify(plain));
    assertEquals(
      fixture.github.openedPullRequests()[mismatched + 1]!.draft,
      false,
    );
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("a description refused in pr_description is rewritten, and open_pull_request does not fail on it", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const stepId = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.run_steps (id, organization_id, run_id, step_key,
         position, iteration, status, input)
       values ($1, $2, $3, 'pr_description', 1, 0, 'running', '{}')`,
      [stepId, seed.organizationId, runId],
    );
    await fixture.pgDatabase.query(
      `insert into bakery.jobs (id, organization_id, run_step_id, action,
         status, current_fence, input)
       values ($1, $2, $3, 'harness.write', 'running', 1, $4)`,
      [
        crypto.randomUUID(),
        seed.organizationId,
        stepId,
        JSON.stringify({ revision: JUDGED_HEAD }),
      ],
    );
    const textOf = (evidence: string) =>
      [
        "Title: fix(retry): wait before retrying",
        "",
        "Ticket: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Task: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Walkthrough: not requested",
        "",
        "## Purpose",
        "",
        "The retry now waits.",
        "",
        "## Risk",
        "",
        "Level: Low",
        "",
        "- A retry starts later; revert the commit to roll back.",
        "",
        "## Special things to note",
        "",
        "- None.",
        "",
        "## Change outline",
        "",
        "No structural change: the retry reads one more delay from its input.",
        "",
        "## Decisions",
        "",
        "- None.",
        "",
        "## Evidence @ 0123456",
        "",
        evidence,
        "",
        "## Verification",
        "",
        "- [ ] Backend verified (reviewer): contracts and errors behave as described.",
        "- [ ] UI verified (design-ux): no visible change.",
        "- [ ] Implementation clean (reviewer): follows existing patterns.",
        "- [ ] Tests cover the change (qa): new behavior has tests.",
        "",
      ].join("\n");
    const artifact = await fixture.pgDatabase.query<{
      id: string;
      revision: number;
      version: number;
      current_version_id: string | null;
    }>(
      `insert into bakery.artifacts (organization_id, task_id, artifact_type,
         name)
       values ($1, $2, 'bakery-pr-description-repository-rules', 'pr-rewritten')
       returning id, revision, version, current_version_id`,
      [seed.organizationId, seed.taskId],
    );
    const parent = artifact.rows[0]!;
    const publish = async (text: string) => {
      const content = new TextEncoder().encode(text);
      const sha256 = await sha256Bytes(content);
      const response = await withPgTransaction(
        fixture.pgDatabase,
        (transaction) =>
          commitArtifactVersion(transaction, {
            scope: {
              organizationId: seed!.organizationId,
              taskId: seed!.taskId,
              applicationId: null,
              repositoryId: seed!.repositoryId,
              conversationId: null,
            },
            parent: {
              id: parent.id,
              revision: parent.revision,
              version: parent.version,
              currentVersionId: parent.current_version_id,
            },
            version: {
              parentVersionId: null,
              runStepId: stepId,
              authorId: fixture.adminId,
              subjectHeadSha: null,
              subjectBaseSha: null,
              stepKey: "pr_description",
              metadata: {},
              content,
              sha256,
              mediaType: "text/markdown",
            },
            promotion: { kind: "human" },
          }),
      );
      return { artifactId: parent.id, versionId: String(response.id), sha256 };
    };

    const refusal = await assertRejects(() =>
      publish(textOf("- Required checks passed."))
    ) as { code?: string };
    assertEquals(refusal.code, "UNPROCESSABLE");
    assertEquals(
      JSON.stringify(refusal).includes(
        "description_claims_pass_without_result",
      ),
      true,
      JSON.stringify(refusal),
    );
    const stored = await fixture.pgDatabase.query(
      "select 1 from bakery.artifact_versions where organization_id = $1 and artifact_id = $2",
      [seed.organizationId, parent.id],
    );
    assertEquals(stored.rows.length, 0);

    const rewritten = await publish(
      textOf("- tests/unit/retry_test.ts proves the retry waits."),
    );
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const opened = await runner.run({
      organizationId: seed.organizationId,
      runId,
      taskId: seed.taskId,
      repositoryId: seed.repositoryId,
      requestedBy: fixture.adminId,
      traceId: crypto.randomUUID().replaceAll("-", ""),
      stepKey: "deliver.open-rewritten",
      iteration: 1,
      action: "delivery.open_pull_request",
      input: {
        headBranch: "bakery/deliver.open-rewritten",
        description: rewritten,
      },
    });
    assertEquals(opened.kind, "completed", JSON.stringify(opened));
    assertEquals(fixture.github.openedPullRequests().length, 1);
  } finally {
    if (seed) {
      await fixture.pgDatabase.query(
        `delete from bakery.jobs where organization_id = $1
           and run_step_id in (select id from bakery.run_steps
                                where organization_id = $1)`,
        [seed.organizationId],
      );
      await fixture.pgDatabase.query(
        "delete from bakery.run_steps where organization_id = $1",
        [seed.organizationId],
      );
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

const CLAIMING_DESCRIPTION = [
  "Title: fix(retry): wait before retrying",
  "",
  "Ticket: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Task: [#60](https://github.com/MarkTripoli/bakery/issues/60) | Walkthrough: not requested",
  "",
  "## Purpose",
  "",
  "The retry now waits.",
  "",
  "## Risk",
  "",
  "Level: Low",
  "",
  "- A retry starts later; revert the commit to roll back.",
  "",
  "## Special things to note",
  "",
  "- None.",
  "",
  "## Change outline",
  "",
  "No structural change: the retry reads one more delay from its input.",
  "",
  "## Decisions",
  "",
  "- None.",
  "",
  "## Evidence @ 0123456",
  "",
  "- Required checks passed.",
  "",
  "## Verification",
  "",
  "- [ ] Backend verified (reviewer): contracts and errors behave as described.",
  "- [ ] UI verified (design-ux): no visible change.",
  "- [ ] Implementation clean (reviewer): follows existing patterns.",
  "- [ ] Tests cover the change (qa): new behavior has tests.",
  "",
].join("\n");

async function publishDescriptionJudgedByNewestJob(
  fixture: Fixture,
  seed: Seed,
  revisions: { older: string; newer: string },
): Promise<unknown> {
  const runId = await seedRun(fixture, seed);
  const stepId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.run_steps (id, organization_id, run_id, step_key,
       position, iteration, status, input)
     values ($1, $2, $3, 'pr_description', 1, 0, 'running', '{}')`,
    [stepId, seed.organizationId, runId],
  );
  for (
    const [revision, age] of [[revisions.older, "2 hours"], [
      revisions.newer,
      "1 hour",
    ]]
  ) {
    await fixture.pgDatabase.query(
      `insert into bakery.jobs (id, organization_id, run_step_id, action,
         status, current_fence, input, created_at)
       values ($1, $2, $3, 'harness.write', 'running', 1, $4,
         now() - $5::interval)`,
      [
        crypto.randomUUID(),
        seed.organizationId,
        stepId,
        JSON.stringify({ revision }),
        age,
      ],
    );
  }
  const artifact = await fixture.pgDatabase.query<{
    id: string;
    revision: number;
    version: number;
    current_version_id: string | null;
  }>(
    `insert into bakery.artifacts (organization_id, task_id, artifact_type,
       name)
     values ($1, $2, 'bakery-pr-description-repository-rules', $3)
     returning id, revision, version, current_version_id`,
    [seed.organizationId, seed.taskId, `pr-${crypto.randomUUID()}`],
  );
  const parent = artifact.rows[0]!;
  const content = new TextEncoder().encode(CLAIMING_DESCRIPTION);
  const sha256 = await sha256Bytes(content);
  return await withPgTransaction(
    fixture.pgDatabase,
    (transaction) =>
      commitArtifactVersion(transaction, {
        scope: {
          organizationId: seed.organizationId,
          taskId: seed.taskId,
          applicationId: null,
          repositoryId: seed.repositoryId,
          conversationId: null,
        },
        parent: {
          id: parent.id,
          revision: parent.revision,
          version: parent.version,
          currentVersionId: parent.current_version_id,
        },
        version: {
          parentVersionId: null,
          runStepId: stepId,
          authorId: fixture.adminId,
          subjectHeadSha: null,
          subjectBaseSha: null,
          stepKey: "pr_description",
          metadata: {},
          content,
          sha256,
          mediaType: "text/markdown",
        },
        promotion: { kind: "human" },
      }),
  ).then(() => "published", (error: unknown) => error);
}

test("a description is judged against the evidence of the step's newest job, and a refused one stores nothing", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const newestJudged = await publishDescriptionJudgedByNewestJob(
      fixture,
      seed,
      { older: "", newer: JUDGED_HEAD },
    );
    assertEquals(
      (newestJudged as { code?: string }).code,
      "UNPROCESSABLE",
      JSON.stringify(newestJudged),
    );
    assertEquals(
      JSON.stringify(newestJudged).includes(
        "description_claims_pass_without_result",
      ),
      true,
      JSON.stringify(newestJudged),
    );
    const stored = await fixture.pgDatabase.query(
      "select 1 from bakery.artifact_versions where organization_id = $1",
      [seed.organizationId],
    );
    assertEquals(stored.rows.length, 0);
    const olderIgnored = await publishDescriptionJudgedByNewestJob(
      fixture,
      seed,
      { older: JUDGED_HEAD, newer: "" },
    );
    assertEquals(olderIgnored, "published");
  } finally {
    if (seed) {
      await fixture.pgDatabase.query(
        `delete from bakery.jobs where organization_id = $1
           and run_step_id in (select id from bakery.run_steps
                                where organization_id = $1)`,
        [seed.organizationId],
      );
      await fixture.pgDatabase.query(
        "delete from bakery.run_steps where organization_id = $1",
        [seed.organizationId],
      );
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("the real open step completes for a run that continues an earlier run's pull request, takes the row over, and completes again on retry", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const firstRun = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const branch = "bakery/continued-step-branch";
    const step = (runId: string) => ({
      organizationId: seed!.organizationId,
      runId,
      taskId: seed!.taskId,
      repositoryId: seed!.repositoryId,
      requestedBy: fixture.adminId,
      traceId: crypto.randomUUID().replaceAll("-", ""),
      stepKey: "deliver.open",
      iteration: 1,
      action: "delivery.open_pull_request",
      input: { headBranch: branch, title: "Continued" },
    });
    const first = await runner.run(step(firstRun));
    assertEquals(first.kind, "completed", JSON.stringify(first));
    const opened = (first as {
      output: { providerNumber: number; headSha: string };
    }).output;
    const nextRun = crypto.randomUUID();
    await fixture.pgDatabase.query(
      `insert into bakery.workflow_runs (id, organization_id, task_id,
         workflow_version_id, requested_by, status, snapshot, budget_limit_usd,
         application_id, repository_id, repository_profile_id,
         repository_profile_revision, repository_profile_digest)
       select $3, organization_id, task_id, workflow_version_id, requested_by,
              'running',
              snapshot || jsonb_build_object('continuesPullRequest',
                jsonb_build_object('number', $4::int, 'repositoryId', $5::text,
                  'branch', $6::text, 'headSha', $7::text)),
              budget_limit_usd, application_id, repository_id,
              repository_profile_id, repository_profile_revision,
              repository_profile_digest
         from bakery.workflow_runs
        where organization_id = $1 and id = $2`,
      [
        seed.organizationId,
        firstRun,
        nextRun,
        opened.providerNumber,
        seed.repositoryId,
        branch,
        opened.headSha,
      ],
    );
    const second = await runner.run(step(nextRun));
    assertEquals(second.kind, "completed", JSON.stringify(second));
    assertEquals(
      (second as { output: { runId: string } }).output.runId,
      nextRun,
    );
    const retried = await runner.run(step(nextRun));
    assertEquals(retried.kind, "completed", JSON.stringify(retried));
    assertEquals(fixture.github.openedPullRequests().length, 1);
    const rows = await fixture.pgDatabase.query<{ run_id: string }>(
      `select run_id from bakery.pull_requests
        where organization_id = $1 and task_id = $2`,
      [seed.organizationId, seed.taskId],
    );
    assertEquals(rows.rows.map((row) => row.run_id), [nextRun]);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("a run on a named branch rewrites the description of the pull request opened there by hand", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const repositoryExternalId = Number(connection.selected[0]!.external_id);
    const branch = "feature/opened-by-hand";
    const byHand = fixture.github.seedPullRequest(repositoryExternalId);
    byHand.headRef = branch;
    byHand.baseRef = "main";
    fixture.github.seedIssueDetail(repositoryExternalId, byHand.number, {
      body: "Written by hand.",
    });
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = snapshot || jsonb_build_object(
            'continuesBranch', jsonb_build_object('repositoryId', $3::text,
              'branch', $4::text, 'headSha', $5::text),
            'startBranch', jsonb_build_object('branch', $4::text,
              'pushes', true))
        where organization_id = $1 and id = $2`,
      [
        seed.organizationId,
        runId,
        seed.repositoryId,
        branch,
        byHand.headSha,
      ],
    );
    const opened = await openPullRequestForRun(
      fixture.runtimePgDatabase!,
      {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
      {
        organizationId: seed.organizationId,
        taskId: seed.taskId,
        runId,
        principalId: fixture.adminId,
        repositoryId: seed.repositoryId,
        headBranch: branch,
        baseBranch: "main",
        title: "Continued",
        body: "What the run changed.",
        readBack: true,
      },
      AbortSignal.timeout(30_000),
    );
    assertEquals(opened.providerNumber, byHand.number);
    assertEquals(opened.runId, runId);
    assertEquals(fixture.github.openedPullRequests().length, 0);
    assertEquals(fixture.github.updatedPullRequests(), [{
      repositoryId: repositoryExternalId,
      number: byHand.number,
      title: "Continued",
      body: "What the run changed.",
    }]);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("a publish that fails once is retried alone and then succeeds, while build and review stay untouched", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const stepIds = new Map<string, string>();
    for (
      const [position, stepKey, status] of [
        [1, "implement", "completed"],
        [2, "review", "completed"],
        [3, "pr_description", "failed"],
      ] as const
    ) {
      const stepId = crypto.randomUUID();
      stepIds.set(stepKey, stepId);
      await fixture.pgDatabase.query(
        `insert into bakery.run_steps (id, organization_id, run_id, step_key,
           position, iteration, status, input)
         values ($1, $2, $3, $4, $5, 0, $6, '{}')`,
        [stepId, seed.organizationId, runId, stepKey, position, status],
      );
    }
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set status = 'failed', finished_at = now(),
              snapshot = snapshot || '{"runtime":{}}'::jsonb
        where organization_id = $1 and id = $2`,
      [seed.organizationId, runId],
    );
    await fixture.pgDatabase.query(
      `update bakery.tasks set status = 'failed', current_run_id = $3
        where organization_id = $1 and id = $2`,
      [seed.organizationId, seed.taskId, runId],
    );
    const publish = (input: Record<string, unknown>) =>
      runner.run({
        organizationId: seed!.organizationId,
        runId,
        taskId: seed!.taskId,
        repositoryId: seed!.repositoryId,
        requestedBy: fixture.adminId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey: "deliver.open",
        iteration: 1,
        action: "delivery.open_pull_request",
        input,
      });
    const stepStates = async () => {
      const rows = await fixture.pgDatabase.query<
        { step_key: string; status: string; iteration: number }
      >(
        `select step_key, status, iteration from bakery.run_steps
          where organization_id = $1 and run_id = $2
          order by position`,
        [seed!.organizationId, runId],
      );
      return rows.rows;
    };
    const before = await stepStates();

    const failed = await publish({ title: "No branch" });
    assertEquals(failed.kind, "failed", JSON.stringify(failed));
    assertEquals(fixture.github.openedPullRequests().length, 0);

    await withPgTransaction(
      fixture.pgDatabase,
      (transaction) =>
        retryFailedStep(transaction, {
          organizationId: seed!.organizationId,
          principalId: fixture.adminId,
          runId,
          stepId: stepIds.get("pr_description")!,
          requestId: crypto.randomUUID(),
          traceId: crypto.randomUUID().replaceAll("-", ""),
        }),
    );
    assertEquals(await stepStates(), [
      before[0],
      before[1],
      { step_key: "pr_description", status: "failed", iteration: -1 },
    ]);
    const run = await fixture.pgDatabase.query<{ status: string }>(
      "select status from bakery.workflow_runs where organization_id = $1 and id = $2",
      [seed.organizationId, runId],
    );
    assertEquals(run.rows[0]!.status, "queued");

    const retried = await publish({
      headBranch: "bakery/retried-publish",
      title: "Retried publish",
    });
    assertEquals(retried.kind, "completed", JSON.stringify(retried));
    assertEquals(fixture.github.openedPullRequests().length, 1);
    assertEquals((await stepStates()).slice(0, 2), before.slice(0, 2));
  } finally {
    if (seed) {
      await fixture.pgDatabase.query(
        "delete from bakery.run_steps where organization_id = $1",
        [seed.organizationId],
      );
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

async function seedHeadStill(
  fixture: Awaited<ReturnType<typeof openGitHubAppFixture>>,
  seed: Seed,
  runId: string,
  name: string,
  headSha: string,
): Promise<void> {
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const artifactId = crypto.randomUUID();
  await fixture.pgDatabase.query(
    `insert into bakery.artifacts (id, organization_id, task_id,
       artifact_type, name)
     values ($1, $2, $3, 'other', $4)`,
    [artifactId, seed.organizationId, seed.taskId, name],
  );
  await fixture.pgDatabase.query(
    `insert into bakery.artifact_versions (organization_id, artifact_id,
       task_id, revision, author_id, subject_revision, metadata, content,
       sha256, size_bytes, media_type, run_id, publication_status)
     values ($1, $2, $3, 1, $4, $5, '{"immutable":true}', $6, $7, $8,
       'image/png', $9, 'current')`,
    [
      seed.organizationId,
      artifactId,
      seed.taskId,
      fixture.adminId,
      headSha,
      png,
      await sha256Bytes(png),
      png.byteLength,
      runId,
    ],
  );
}

const STILL_VIEWS = ["desktop", "phone"] as const;
const STILL_THEMES = ["light", "dark"] as const;

function committingClient(
  fixture: Awaited<ReturnType<typeof openGitHubAppFixture>>,
  evidenceCommit: string,
  committed: { branch: string; path: string; token: string }[],
) {
  return {
    ...fixture.github.client,
    commitNewFile: (
      ...[request]: Parameters<typeof fixture.github.client.commitNewFile>
    ) => {
      committed.push({
        branch: request.branch,
        path: request.path,
        token: request.token,
      });
      return Promise.resolve({
        kind: "committed" as const,
        commitSha: evidenceCommit,
      });
    },
  };
}

test("a new pull request's body shows the four stills of its head, committed to pr-evidence", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const repositoryExternalId = Number(connection.selected[0]!.external_id);
    const evidenceCommit = "fedcba9876543210fedcba9876543210fedcba98";
    const stillName = (view: string, theme: string) =>
      `task-${view}-${theme}.png`;
    const seedStill = (name: string, headSha: string) =>
      seedHeadStill(fixture, seed!, runId, name, headSha);
    for (const view of ["desktop", "phone"]) {
      for (const theme of ["light", "dark"]) {
        await seedStill(stillName(view, theme), JUDGED_HEAD);
      }
    }
    await seedStill("task-desktop-light-scrolled.png", OTHER_HEAD);
    const committed: { branch: string; path: string; token: string }[] = [];
    const client = {
      ...fixture.github.client,
      openPullRequest: async (
        ...args: Parameters<typeof fixture.github.client.openPullRequest>
      ) => {
        const outcome = await fixture.github.client.openPullRequest(...args);
        if (outcome.kind === "opened") {
          fixture.github.pushPullRequestHead(
            repositoryExternalId,
            outcome.number,
            {
              headSha: JUDGED_HEAD,
              additions: 1,
              deletions: 0,
              changedFiles: 1,
            },
            0,
          );
        }
        return outcome;
      },
      commitNewFile: (
        ...[request]: Parameters<typeof fixture.github.client.commitNewFile>
      ) => {
        committed.push({
          branch: request.branch,
          path: request.path,
          token: request.token,
        });
        return Promise.resolve({
          kind: "committed" as const,
          commitSha: evidenceCommit,
        });
      },
    };
    const opened = await openPullRequestForRun(
      fixture.runtimePgDatabase!,
      {
        database: fixture.runtimePgDatabase!,
        github: client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
      {
        organizationId: seed.organizationId,
        taskId: seed.taskId,
        runId,
        principalId: fixture.adminId,
        repositoryId: seed.repositoryId,
        headBranch: "bakery/stills-branch",
        title: "Stills",
        headSha: JUDGED_HEAD,
      },
      AbortSignal.timeout(30_000),
    );
    assertEquals(opened.headSha, JUDGED_HEAD);
    assertEquals(committed.length, 4);
    assertEquals(
      committed.every((commit) =>
        commit.branch === "pr-evidence" &&
        commit.path.startsWith(`pr-${opened.providerNumber}/0123456/`) &&
        commit.token !== ""
      ),
      true,
    );
    const updates = fixture.github.updatedPullRequests();
    assertEquals(updates.length, 1);
    assertEquals(updates[0]!.number, opened.providerNumber);
    assertEquals(updates[0]!.body.includes(`Stills at ${JUDGED_HEAD}`), true);
    for (const view of ["desktop", "phone"]) {
      for (const theme of ["light", "dark"]) {
        assertEquals(
          updates[0]!.body.includes(
            `${evidenceCommit}/pr-${opened.providerNumber}/0123456/${
              stillName(view, theme)
            }`,
          ),
          true,
          updates[0]!.body,
        );
      }
    }
    assertEquals(updates[0]!.body.includes("scrolled"), false);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("a continued run's new head puts its stills into the rewritten description", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const repositoryExternalId = Number(connection.selected[0]!.external_id);
    const branch = "bakery/continued-stills-branch";
    const evidenceCommit = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
    const committed: { branch: string; path: string; token: string }[] = [];
    const registration = {
      database: fixture.runtimePgDatabase!,
      github: committingClient(fixture, evidenceCommit, committed),
      secretsKey: fixture.secretsKey,
      broker: fixture.broker,
    };
    const body =
      "## Evidence @ 18a0643a29\n\n## Verification\n\n- [ ] Tests cover (qa): y.";
    const first = await openPullRequestForRun(
      fixture.runtimePgDatabase!,
      registration,
      {
        organizationId: seed.organizationId,
        taskId: seed.taskId,
        runId,
        principalId: fixture.adminId,
        repositoryId: seed.repositoryId,
        headBranch: branch,
        title: "first-round",
        body,
      },
      AbortSignal.timeout(30_000),
    );
    assertEquals(committed.length, 0);
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = snapshot || jsonb_build_object('continuesPullRequest',
            jsonb_build_object('number', $3::int, 'repositoryId', $4::text,
              'branch', $5::text, 'headSha', $6::text))
        where organization_id = $1 and id = $2`,
      [
        seed.organizationId,
        runId,
        first.providerNumber,
        seed.repositoryId,
        branch,
        first.headSha,
      ],
    );
    const newHead = "d".repeat(40);
    for (const view of STILL_VIEWS) {
      for (const theme of STILL_THEMES) {
        await seedHeadStill(
          fixture,
          seed,
          runId,
          `task-${view}-${theme}.png`,
          newHead,
        );
      }
    }
    fixture.github.pushPullRequestHead(
      repositoryExternalId,
      first.providerNumber,
      { headSha: newHead, additions: 2, deletions: 0, changedFiles: 1 },
      1,
    );
    const second = await openPullRequestForRun(
      fixture.runtimePgDatabase!,
      registration,
      {
        organizationId: seed.organizationId,
        taskId: seed.taskId,
        runId,
        principalId: fixture.adminId,
        repositoryId: seed.repositoryId,
        headBranch: branch,
        title: "second-round",
        body,
        headSha: newHead,
      },
      AbortSignal.timeout(30_000),
    );
    assertEquals(second.providerNumber, first.providerNumber);
    assertEquals(fixture.github.openedPullRequests().length, 1);
    assertEquals(committed.length, 4);
    assertEquals(
      committed.every((commit) =>
        commit.branch === "pr-evidence" &&
        commit.path.startsWith(`pr-${first.providerNumber}/ddddddd/`)
      ),
      true,
    );
    const updates = fixture.github.updatedPullRequests();
    assertEquals(updates.length, 1);
    assertEquals(updates[0]!.body.includes(`Stills at ${newHead}`), true);
    for (const view of STILL_VIEWS) {
      for (const theme of STILL_THEMES) {
        assertEquals(
          updates[0]!.body.includes(
            `${evidenceCommit}/pr-${first.providerNumber}/ddddddd/task-${view}-${theme}.png`,
          ),
          true,
          updates[0]!.body,
        );
      }
    }
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});

test("a continued run rewrites the open pull request's description for its new head and keeps only ticks for that head", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    seed = await seedTaskAndRepository(fixture, connection.selected[0]);
    const runId = await seedRun(fixture, seed);
    const runner = createOpenPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const branch = "bakery/continued-branch";
    const step = (runId: string, stepKey: string, body: string) =>
      runner.run({
        organizationId: seed!.organizationId,
        runId,
        taskId: seed!.taskId,
        repositoryId: seed!.repositoryId,
        requestedBy: fixture.adminId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey,
        iteration: 1,
        action: "delivery.open_pull_request",
        input: { headBranch: branch, title: stepKey, body },
      });
    const first = await step(
      runId,
      "first-round",
      "## Evidence @ 18a0643a29\n\n## Verification\n\n- [ ] Backend verified (reviewer): x.\n- [ ] Tests cover (qa): y.",
    );
    assertEquals(first.kind, "completed", JSON.stringify(first));
    const opened = (first as {
      output: { providerNumber: number; headSha: string };
    }).output;
    const head = opened.headSha;
    fixture.github.seedIssueDetail(
      Number(connection.selected[0]!.external_id),
      opened.providerNumber,
      {
        body: [
          "## Evidence @ 18a0643a29",
          "",
          "## Verification",
          "",
          `- [x] Backend verified (orch-pm) @ ${head.slice(0, 7)}: passes.`,
          "- [x] Tests cover (orch-pm) @ 18a0643: old head.",
        ].join("\n"),
      },
    );
    await fixture.pgDatabase.query(
      `update bakery.workflow_runs
          set snapshot = snapshot || jsonb_build_object('continuesPullRequest',
            jsonb_build_object('number', $3::int, 'repositoryId', $4::text,
              'branch', $5::text, 'headSha', $6::text))
        where organization_id = $1 and id = $2`,
      [
        seed.organizationId,
        runId,
        opened.providerNumber,
        seed.repositoryId,
        branch,
        head,
      ],
    );
    const fresh = [
      `## Evidence @ ${head.slice(0, 10)}`,
      "",
      "## Verification",
      "",
      "- [ ] Backend verified (reviewer): x.",
      "- [ ] Tests cover (qa): y.",
    ].join("\n");
    const second = await step(runId, "second-round", fresh);
    assertEquals(second.kind, "completed", JSON.stringify(second));
    assertEquals(fixture.github.openedPullRequests().length, 1);
    assertEquals(fixture.github.updatedPullRequests(), [{
      repositoryId: Number(connection.selected[0]!.external_id),
      number: opened.providerNumber,
      title: "second-round",
      body: [
        `## Evidence @ ${head.slice(0, 10)}`,
        "",
        "## Verification",
        "",
        `- [x] Backend verified (orch-pm) @ ${head.slice(0, 7)}: passes.`,
        "- [ ] Tests cover (qa): y.",
      ].join("\n"),
    }]);
    fixture.github.refusePullRequestUpdates(422);
    const refused = await step(runId, "third-round", fresh);
    fixture.github.refusePullRequestUpdates(null);
    assertEquals(refused.kind, "failed", JSON.stringify(refused));
    assertEquals(
      JSON.stringify(refused).includes("pull_request_update_refused"),
      true,
      JSON.stringify(refused),
    );
    assertEquals(fixture.github.updatedPullRequests().length, 1);
    fixture.github.serveReadsAfterPullRequestUpdate([
      (pull, beforeUpdate) => ({ ...pull, updatedAt: beforeUpdate.updatedAt }),
    ]);
    const lagged = await step(runId, "lagged-read-round", fresh);
    assertEquals(lagged.kind, "completed", JSON.stringify(lagged));
    fixture.github.serveReadsAfterPullRequestUpdate([
      (pull) => pull,
      (pull) => ({ ...pull, headSha: "f".repeat(40) }),
    ]);
    const moved = await step(runId, "moved-head-round", fresh);
    assertEquals(fixture.github.pullReadsAfterPullRequestUpdate(), 2);
    fixture.github.serveReadsAfterPullRequestUpdate([]);
    assertEquals(moved.kind, "failed", JSON.stringify(moved));
    assertEquals(
      JSON.stringify(moved).includes(
        "provider_pull_request_changed_during_registration",
      ),
      true,
      JSON.stringify(moved),
    );
    fixture.github.serveStaleBodyReadsAfterPullRequestUpdate(1);
    const staleBodyRead = await openPullRequestForRun(
      fixture.runtimePgDatabase!,
      {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
      {
        organizationId: seed.organizationId,
        taskId: seed.taskId,
        runId,
        principalId: fixture.adminId,
        repositoryId: seed.repositoryId,
        headBranch: branch,
        title: "stale-body-round",
        body: `${fresh}\n- [ ] Docs match (qa): z.`,
        readBack: true,
      },
      AbortSignal.timeout(30_000),
    );
    fixture.github.serveStaleBodyReadsAfterPullRequestUpdate(0);
    assertEquals(staleBodyRead.providerNumber, opened.providerNumber);
    const openContinued = (title: string, headSha: string) =>
      openPullRequestForRun(
        fixture.runtimePgDatabase!,
        {
          database: fixture.runtimePgDatabase!,
          github: fixture.github.client,
          secretsKey: fixture.secretsKey,
          broker: fixture.broker,
        },
        {
          organizationId: seed!.organizationId,
          taskId: seed!.taskId,
          runId,
          principalId: fixture.adminId,
          repositoryId: seed!.repositoryId,
          headBranch: branch,
          title,
          body: fresh,
          headSha,
        },
        AbortSignal.timeout(30_000),
      );
    const repositoryExternalId = Number(connection.selected[0]!.external_id);
    const pushedHead = "d".repeat(40);
    fixture.github.pushPullRequestHead(
      repositoryExternalId,
      opened.providerNumber,
      { headSha: pushedHead, additions: 12, deletions: 3, changedFiles: 2 },
      1,
    );
    const afterPush = await openContinued("after-push-round", pushedHead);
    assertEquals(afterPush.headSha, pushedHead);
    const outsideHead = "e".repeat(40);
    fixture.github.pushPullRequestHead(
      repositoryExternalId,
      opened.providerNumber,
      { headSha: outsideHead, additions: 13, deletions: 3, changedFiles: 2 },
      1,
    );
    const readsBeforeOutside = fixture.github.pullRequestReads();
    const outside = await openContinued("outside-push-round", pushedHead)
      .then(() => null, (error: unknown) => error);
    assertEquals(
      JSON.stringify(outside).includes(
        "provider_pull_request_changed_during_registration",
      ),
      true,
      JSON.stringify(outside),
    );
    assertEquals(fixture.github.pullRequestReads() - readsBeforeOutside, 2);
    const reversedPush = "a".repeat(40);
    fixture.github.pushPullRequestHead(
      repositoryExternalId,
      opened.providerNumber,
      { headSha: reversedPush, additions: 14, deletions: 3, changedFiles: 2 },
      0,
    );
    fixture.github.serveReadsAfterPullRequestUpdate([
      (pull) => pull,
      (pull, beforeUpdate) => ({
        ...beforeUpdate,
        headSha: outsideHead,
        updatedAt: beforeUpdate.updatedAt,
      }),
    ]);
    const reversed = await openContinued(
      "reversed-read-round",
      reversedPush.toUpperCase(),
    );
    fixture.github.serveReadsAfterPullRequestUpdate([]);
    assertEquals(reversed.headSha, reversedPush);
    const outsideChanges: [
      string,
      (pull: FakePullRequest) => FakePullRequest,
    ][] = [
      ["closed-round", (pull) => ({ ...pull, state: "closed" })],
      [
        "merged-round",
        (pull) => ({
          ...pull,
          state: "closed",
          merged: true,
          mergedSha: "c".repeat(40),
        }),
      ],
    ];
    for (const [title, change] of outsideChanges) {
      fixture.github.serveReadsAfterPullRequestUpdate([
        (pull) => pull,
        change,
      ]);
      const changed = await openContinued(title, reversedPush)
        .then(() => null, (error: unknown) => error);
      const reads = fixture.github.pullReadsAfterPullRequestUpdate();
      fixture.github.serveReadsAfterPullRequestUpdate([]);
      assertEquals(
        JSON.stringify(changed).includes(
          "provider_pull_request_changed_during_registration",
        ),
        true,
        `${title}: ${JSON.stringify(changed)}`,
      );
      assertEquals(reads, 2, title);
    }
    fixture.github.serveReadsAfterPullRequestUpdate([
      (pull) => pull,
      (pull) => ({ ...pull, baseSha: "b".repeat(40) }),
    ]);
    const rebased = await openContinued("base-synced-round", reversedPush);
    fixture.github.serveReadsAfterPullRequestUpdate([]);
    assertEquals(rebased.headSha, reversedPush);
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});
