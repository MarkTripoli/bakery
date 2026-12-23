import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  enabledConnection,
  openGitHubAppFixture,
} from "../helpers/github-app-registration.ts";
import {
  removeSeed,
  seedTaskAndRepository,
} from "../helpers/github-intake/seed.ts";
import {
  removeRunSeed,
  type Seed,
  seedRun,
} from "../helpers/workflow-step-run-seed.ts";
import { createCheckoutPullRequestStepRunner } from "../../apps/server/src/modules/delivery/checkout-pull-request-step.ts";

const UNSEEDED_NUMBER = 987654;

test("a delivery.checkout_pull_request step answers the head of an open pull request and refuses every other case", async () => {
  const fixture = await openGitHubAppFixture();
  let seed: Seed | undefined;
  try {
    const connection = await enabledConnection(fixture, { selected: 1 });
    const resource = connection.selected[0]!;
    seed = await seedTaskAndRepository(fixture, resource);
    const runId = await seedRun(fixture, seed);
    const externalId = Number(resource.external_id);
    const open = fixture.github.seedPullRequest(externalId, { state: "open" });
    const closed = fixture.github.seedPullRequest(externalId, {
      state: "closed",
    });
    const runner = createCheckoutPullRequestStepRunner({
      database: fixture.runtimePgDatabase!,
      registration: {
        database: fixture.runtimePgDatabase!,
        github: fixture.github.client,
        secretsKey: fixture.secretsKey,
        broker: fixture.broker,
      },
    });
    const attempt = (pullRequest: string) =>
      runner.run({
        organizationId: seed!.organizationId,
        runId,
        taskId: seed!.taskId,
        repositoryId: seed!.repositoryId,
        requestedBy: fixture.adminId,
        traceId: crypto.randomUUID().replaceAll("-", ""),
        stepKey: "flow.checkout",
        iteration: 0,
        action: "delivery.checkout_pull_request",
        input: { pullRequest },
      });
    const refusal = (result: Awaited<ReturnType<typeof attempt>>) => [
      result.kind,
      (result as { code?: string }).code,
      (result as { message?: string }).message,
    ];
    assertEquals(runner.handles("delivery.checkout_pull_request"), true);
    assertEquals(runner.handles("delivery.open_pull_request"), false);

    const completed = await attempt(String(open.number));
    assertEquals(completed, {
      kind: "completed",
      output: {
        repositoryId: seed.repositoryId,
        number: open.number,
        headSha: open.headSha,
      },
    });
    const named = await attempt(
      `https://github.com/${
        resource.display_name.toUpperCase()
      }/pull/${open.number}`,
    );
    assertEquals(named, completed);

    assertEquals(
      refusal(await attempt("acme/widgets")),
      ["failed", "STEP_INPUT_INVALID", "pull_request_reference_invalid"],
    );
    assertEquals(
      refusal(
        await attempt(
          `https://github.com/other-owner/other-repository/pull/${open.number}`,
        ),
      ),
      [
        "failed",
        "PULL_REQUEST_REPOSITORY_MISMATCH",
        "pull_request_names_another_repository",
      ],
    );
    assertEquals(
      refusal(await attempt(String(UNSEEDED_NUMBER))),
      ["failed", "PULL_REQUEST_NOT_FOUND", "pull_request_not_found"],
    );
    assertEquals(
      refusal(await attempt(String(closed.number))),
      ["failed", "PULL_REQUEST_NOT_OPEN", "pull_request_not_open"],
    );

    fixture.github.failNext("pull", "server_error", 4);
    const outage = await attempt(String(open.number));
    assertEquals(outage.kind, "pending", JSON.stringify(outage));
  } finally {
    if (seed) {
      await removeRunSeed(fixture, seed.organizationId);
      await removeSeed(fixture, seed);
    }
    await fixture.finish();
  }
});
