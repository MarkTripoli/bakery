import { assert, assertEquals } from "@std/assert";
import { upDurableCoreStack } from "../helpers/durable-core/stack.ts";
import {
  postJson,
  responseJson,
} from "../helpers/durable-core/engine-admission.ts";
import {
  assertWorkerRunning,
  fileExists,
  implementJobId,
  launchPresetWorker,
  type PresetRun,
  presetStepId,
  type PresetWorld,
  provisionDelegatedCgroupV2,
  removePaths,
  runAndTaskStatus,
  seedPresetWorld,
  startPresetTaskRun,
  stopPresetWorker,
  until,
  waitForTerminalRun,
} from "../helpers/durable-core/preset-stack.ts";
import type { DurableCoreStack } from "../helpers/durable-core/stack.ts";
import {
  ownedProcessGroup,
  terminateProcessGroup,
} from "./helpers/process-group.ts";

/*
 * Owner-role SQL in this journey, each with no application write path:
 * - provider_pricing_snapshots: pricing is operator authority and `bakery_app`
 *   can only read it (migration 0064); `seedPresetWorld` seeds one snapshot.
 * - The `createSuperuser` bootstrap inside `authenticatedClients`: the stack
 *   has no sign-up path.
 * Everything else (application, agent, version, repository, profile, tasks,
 * dependency, runs, controls) goes through the real API, and the browser only
 * ever talks to the API through the web dev server's proxy.
 */

const BUDGET_LIMIT_USD = "0.10";
const BROWSER_TIMEOUT_MS = 300_000;

type Vite = { origin: string; stop: () => Promise<void> };

/**
 * Serves a production build through `vite preview`. The unbundled dev server
 * answers each hard load with hundreds of module requests, and Chromium then
 * fails some with ERR_INSUFFICIENT_RESOURCES,
 * leaving a blank page on deep links and reloads.
 */
async function startVite(serverOrigin: string): Promise<Vite> {
  const outDir = await Deno.makeTempDir({ prefix: "bakery-journey-web-" });
  const build = await new Deno.Command("pnpm", {
    args: [
      "--dir",
      "apps/web",
      "exec",
      "vite",
      "build",
      "--mode",
      "test",
      "--outDir",
      outDir,
      "--emptyOutDir",
    ],
    stdout: "null",
    stderr: "inherit",
  }).output();
  if (!build.success) {
    await Deno.remove(outDir, { recursive: true });
    throw new Error("JOURNEY_WEB_BUILD_FAILED");
  }
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  const origin = `http://127.0.0.1:${port}`;
  const command = new Deno.Command("setsid", {
    args: [
      "pnpm",
      "--dir",
      "apps/web",
      "exec",
      "vite",
      "preview",
      "--outDir",
      outDir,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    env: {
      ...Deno.env.toObject(),
      BAKERY_SERVER_PORT: new URL(serverOrigin).port,
    },
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const group = ownedProcessGroup(command);
  const stdout = new Response(command.stdout).text();
  const stderr = new Response(command.stderr).text();
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await terminateProcessGroup(group);
    await Promise.all([stdout, stderr]);
    await Deno.remove(outDir, { recursive: true }).catch(() => undefined);
  };
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        if ((await fetch(origin)).ok) return { origin, stop };
      } catch {
        // Vite is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("JOURNEY_VITE_NOT_READY");
  } catch (error) {
    await stop();
    throw error;
  }
}

/** The stack as the browser sees it: every request enters through Vite. */
function throughWebServer(stack: DurableCoreStack, origin: string) {
  const target = new URL(origin);
  return {
    ...stack,
    origin,
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      url.protocol = target.protocol;
      url.host = target.host;
      const headers = new Headers(request.headers);
      if (headers.has("origin")) headers.set("origin", origin);
      const body = request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.clone().arrayBuffer();
      return await fetch(
        new Request(url, { method: request.method, headers, body }),
      );
    },
  } satisfies DurableCoreStack;
}

async function presetRun(
  stack: DurableCoreStack,
  world: PresetWorld,
  taskId: string,
  runId: string,
): Promise<PresetRun> {
  return {
    taskId,
    runId,
    briefStepId: await presetStepId(stack, world, runId, "brief"),
  };
}


const OUT = Deno.env.get("FRESH_OUT") ?? "/tmp/fresh-out";
const presetBilling = {
  provider: "openai",
  billingAccountId: "preset-exec-account",
  model: "gpt-6-luna",
  billingRoute: "subscription",
  maxTokens: 1_000,
  maxUsdReservation: 0.01,
  pricingMetadataSnapshot: "preset-exec-price-v1",
} as const;

async function sh(cwd: string, ...args: string[]): Promise<string> {
  const result = await new Deno.Command(args[0]!, {
    args: args.slice(1),
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!result.success) {
    throw new Error("SH_FAILED:" + args.join(" ") + ":" + new TextDecoder().decode(result.stderr));
  }
  return new TextDecoder().decode(result.stdout).trim();
}

async function seedClaudeWorld(web: DurableCoreStack, cloneTo: string): Promise<PresetWorld & { snapshotSha: string; bare: string }> {
  const { agentVersionDigest } = await import("../../apps/server/src/modules/agents/postgres.ts");
  const { canonicalJson, sha256Hex } = await import("../../apps/server/src/platform/canonical-json.ts");
  const { seedProviderPricingSnapshot } = await import("../helpers/funded-model-job.ts");
  const { enforceSpendLimits } = await import("../helpers/spend-limits.ts");
  const { closePgDatabase, openPgDatabase } = await import("../../apps/server/src/platform/database.ts");
  const { authenticatedClients, waitForEngineFunctionRegistration } = await import("../helpers/durable-core/engine-admission.ts");
  await waitForEngineFunctionRegistration(web);
  const clients = await authenticatedClients(web);
  const organizationId = clients.identity.organizationId;
  const post = async (path: string, body: unknown, code: string) =>
    await responseJson(
      await postJson(clients.producer, path, body, code + "-" + crypto.randomUUID()),
      201,
      code,
    );
  const application = await post("/v1/applications", {
    slug: "fresh-" + crypto.randomUUID().slice(0, 8),
    name: "Start fresh proof",
    description: "Real-stack proof of Start fresh",
  }, "APPLICATION_CREATE");
  const database = openPgDatabase(web.ownerDatabaseUrl);
  try {
    await enforceSpendLimits(database, organizationId);
    await seedProviderPricingSnapshot(database, { billing: presetBilling });
  } finally {
    await closePgDatabase(database);
  }
  const agent = await post("/v1/agents", {
    slug: "fresh-agent-" + crypto.randomUUID().slice(0, 8),
    name: "Start fresh coding agent",
    description: "Claude coding agent for the Start fresh proof.",
  }, "AGENT_CREATE");
  const agentConfig = { harness: "claude_code", billing: presetBilling };
  const version = await post("/v1/agents/" + agent.id + "/versions", {
    revision: 1,
    config: agentConfig,
    digest: await agentVersionDigest(agentConfig),
  }, "AGENT_VERSION_CREATE");
  const { openRepositoryInspectionHarness, readInspectionAssignment, receiveInspectionSource } = await import("../helpers/repository-inspection.ts");
  const { baseProfileConfig } = await import("../helpers/repository-rule-entries.ts");
  const { appDatabaseUrl } = await import("../helpers/deterministic-checks/e2e-world.ts");
  const ownerPg = openPgDatabase(web.ownerDatabaseUrl);
  const appPg = openPgDatabase(appDatabaseUrl(web));
  const harness = await openRepositoryInspectionHarness(
    { authDb: ownerPg, appPg },
    { organizationId, principalId: clients.identity.principalId },
  );
  try {
    const repository = await harness.createRepository(false, {
      profileConfig: {
        ...baseProfileConfig,
        agentBindings: { "harness.implement": version.id, "harness.repair": version.id, "review.independent": version.id },
      },
      profileHeaders: { "If-Match": '"1"' },
    });
    await harness.onboard(repository.repositoryId);
    const assignment = await readInspectionAssignment(await harness.claim());
    await harness.start(assignment);
    const receipt = await receiveInspectionSource(harness, assignment);
    const report = await harness.report(assignment.input, receipt);
    const result = await harness.result(assignment, report);
    assertEquals(result.status, 200, await result.clone().text());
    const snapshot = await harness.snapshot(repository.repositoryId, assignment.jobId);
    const profileId = assignment.input.profile.id;
    assertEquals(snapshot.active_profile_id, profileId);
    const mapping = JSON.parse(Deno.env.get("BAKERY_TRUSTED_REPOSITORIES_JSON")!) as {
      entries: Array<{ repositoryUuid: string; bareRepositoryPath: string }>;
    };
    const entry = mapping.entries.find(({ repositoryUuid }) => repositoryUuid === repository.repositoryId);
    assert(entry, "no trusted mapping");
    await sh(cloneTo.slice(0, cloneTo.lastIndexOf("/")), "git", "clone", "-q", entry.bareRepositoryPath, cloneTo);
    return {
      clients,
      organizationId,
      applicationId: repository.applicationId,
      repositoryId: repository.repositoryId,
      repositoryProfileId: profileId,
      snapshotSha: repository.snapshotSha,
      bare: entry.bareRepositoryPath,
    } as PresetWorld & { snapshotSha: string; bare: string };
  } finally {
    await harness.close();
    await closePgDatabase(appPg);
    await closePgDatabase(ownerPg);
  }
}

async function main() {
  let stack: DurableCoreStack | undefined;
  let vite: Vite | undefined;
  let lease: Awaited<ReturnType<typeof provisionDelegatedCgroupV2>> | undefined;
  let worker: Awaited<ReturnType<typeof launchPresetWorker>> | undefined;
  await Deno.mkdir("/home/marktripoli/Development/bakery-wt/_fresh-scratch", { recursive: true });
  const scratch = await Deno.makeTempDir({ dir: "/home/marktripoli/Development/bakery-wt/_fresh-scratch", prefix: "run-" });
  await Deno.mkdir(OUT, { recursive: true });
  try {
    const repo = scratch + "/harness-repo";
    const fakeDir = scratch + "/claude-auth";
    await Deno.mkdir(fakeDir);
    await Deno.copyFile("tests/fixtures/fake-harness/fake-claude-slow.sh", fakeDir + "/claude");
    await Deno.chmod(fakeDir + "/claude", 0o755);
    await Deno.writeTextFile(fakeDir + "/fs06-fake.conf", "FS06_FAKE_EDIT_FILE=NOTES.md\nFS06_FAKE_SECONDS=3\n");
    const authDir = fakeDir;
    await Deno.writeTextFile(authDir + "/.credentials.json", '{"claudeAiOauth":{"accessToken":"fake-proof-token"}}\n', { mode: 0o600 });

    stack = await upDurableCoreStack("fresh1423", { jobCompletionTimeout: "30s" });
    vite = await startVite(stack.origin);
    await stack.restartServer({ BAKERY_PUBLIC_BASE_URL: vite.origin });
    const web = throughWebServer(stack, vite.origin);
    lease = await provisionDelegatedCgroupV2("bakery-fresh1423-");
    const world = await seedClaudeWorld(web, repo);
    const repoParent = scratch;
    const baseSha = await sh(repo, "git", "rev-parse", "HEAD");
    assertEquals(baseSha, world.snapshotSha);
    worker = await launchPresetWorker(web, world, {
      cgroupRoot: lease.root,
      serverUrl: stack.origin,
      slots: 1,
      capabilities: ["git", "shell", "web", "model", "reviewer"],
      environment: {
        BAKERY_CLAUDE_HARNESS: "1",
        BAKERY_CLAUDE_HARNESS_REPOSITORY: repo,
        BAKERY_CLAUDE_HARNESS_EXECUTABLE: fakeDir + "/claude",
        BAKERY_CLAUDE_HARNESS_MODEL: "fs06-fake",
        BAKERY_CLAUDE_HARNESS_EFFORT: "high",
        BAKERY_CLAUDE_HARNESS_TIME_LIMIT_MS: "120000",
        BAKERY_CLAUDE_COORDINATOR_EFFORT: "medium",
        BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS: "60000",
        BAKERY_CLAUDE_AUTH_SOURCE_DIR: authDir,
      },
    });
    const liveWorker = worker;
    const task = await responseJson(
      await postJson(world.clients.producer, "/v1/tasks", {
        applicationId: world.applicationId,
        repositoryId: world.repositoryId,
        repositoryProfileId: world.repositoryProfileId,
        taskType: "feature",
        title: "Add a line to the notes",
        description: "Append one line to NOTES.md.",
      }, "fresh-task-" + crypto.randomUUID()),
      201,
      "TASK_CREATE",
    );
    const startRun = async (extra: Record<string, unknown>) => {
      const run = await responseJson(
        await postJson(world.clients.producer, "/v1/tasks/" + task.id + "/runs", {
          presetId: Deno.env.get("FRESH_PRESET") || "fixed-coding",
          executionMode: "repository",
          repositoryProfileId: world.repositoryProfileId,
          budgetLimitUsd: "0.100000",
          ...extra,
        }, "fresh-run-" + crypto.randomUUID()),
        201,
        "RUN_CREATE",
      );
      return { taskId: task.id, runId: run.id, briefStepId: await presetStepId(web, world, run.id, "brief") } as PresetRun;
    };
    const first = await startRun({});
    if (Deno.env.get("FRESH_RACE")) {
      void (async () => {
        const began = Date.now();
        for (;;) {
          const rows = await web.psql(
            "select s.status as step_status, r.status as run_status from bakery.run_steps s join bakery.workflow_runs r on r.id = s.run_id where s.run_id = $1 and s.step_key like '%implement'",
            [first.runId],
          ).catch(() => []);
          const row = rows[0] as { step_status?: string; run_status?: string } | undefined;
          if (row?.step_status === "completed") {
            console.log("RACE_SEEN " + JSON.stringify(row) + " after " + (Date.now() - began));
            const res = await postJson(world.clients.producer, "/v1/runs/" + first.runId + "/controls", { action: "cancel" }, "fresh-cancel-" + crypto.randomUUID());
            console.log("RACE_CANCEL " + res.status + " " + (await res.text()).slice(0, 400));
            return;
          }
          if (row?.run_status === "completed" || Date.now() - began > 140_000) { console.log("RACE_LOST " + JSON.stringify(row)); return; }
          await new Promise((r) => setTimeout(r, 15));
        }
      })();
    }
    const diagnose = async () => {
      const rows = await web.psql(
        "select s.position, s.iteration, s.status as step_status, s.output->>'baseSha' as base, s.output->>'headSha' as head, j.action, j.status as job_status, (select left(a.result::text, 1400) from bakery.job_attempts a where a.job_id = j.id order by a.created_at desc limit 1) as result from bakery.run_steps s left join bakery.jobs j on j.run_step_id = s.id and j.organization_id = s.organization_id where s.run_id = $1 order by s.position, s.iteration",
        [first.runId],
      );
      console.log("DIAG_STEPS=" + JSON.stringify(rows));
      const jobRows = await web.psql("select left((to_jsonb(j) - 'input')::text, 1800) as job from bakery.jobs j where j.action = 'harness.implement' and j.run_step_id in (select id from bakery.run_steps where run_id = $1)", [first.runId]);
      console.log("DIAG_JOB=" + JSON.stringify(jobRows).slice(0, 200));
      const hostRows = await web.psql("select left(to_jsonb(h)::text, 1500) as host from bakery.worker_hosts h", []);
      console.log("DIAG_HOSTS=" + JSON.stringify(hostRows).slice(0, 200));
      try {
        const { withPgTransaction, openPgDatabase: openDb, closePgDatabase: closeDb } = await import("../../apps/server/src/platform/database.ts");
        const { admitRepositoryExecutionJob } = await import("../../packages/persistence/src/repository-admission.ts");
        const { appDatabaseUrl } = await import("../helpers/deterministic-checks/e2e-world.ts");
        const jobIds = await web.psql<{ id: string }>("select j.id from bakery.jobs j where j.action = 'harness.implement' and j.run_step_id in (select id from bakery.run_steps where run_id = $1)", [first.runId]);
        const appDb = openDb(appDatabaseUrl(web));
        try {
          const admitted = await withPgTransaction(appDb, (tx) => admitRepositoryExecutionJob(tx, world.organizationId, jobIds[0]!.id));
          console.log("DIAG_ADMIT_OK=" + JSON.stringify(admitted).slice(0, 600));
        } catch (admitError) {
          console.log("DIAG_ADMIT_ERROR=" + String(admitError) + " " + JSON.stringify((admitError as { params?: unknown }).params ?? null));
        } finally {
          await closeDb(appDb);
        }
      } catch (diagError) {
        console.log("DIAG_ADMIT_SETUP_ERROR=" + String(diagError));
      }
      console.log("DIAG_SETTINGS=" + JSON.stringify(await web.psql("select to_jsonb(s)::text as s from bakery.worker_agent_settings s", [])));
      console.log("DIAG_COMPONENTS=" + JSON.stringify(await web.psql("select to_jsonb(c)::text as c from bakery.worker_components c", [])).slice(0, 1500));
      const serverLog = (await stack!.logs("server")).split("\n").filter((l) => /claim|admission|conflict|error|warn|STATE_/i.test(l)).slice(-12).join("\n");
      console.log("DIAG_SERVER=" + serverLog.slice(-4000));
      const { ownedSystemdUnitOutput } = await import("../helpers/owned-process-group.ts");
      console.log("DIAG_WORKER=" + ownedSystemdUnitOutput(liveWorker.unit).slice(-3000));
    };
    let firstEnd;
    try {
      firstEnd = await waitForTerminalRun(web, world, first, 150_000, () => assertWorkerRunning(liveWorker));
    } catch (error) {
      await diagnose();
      throw error;
    }
    console.log("FIRST_RUN_TERMINAL=" + JSON.stringify(firstEnd));
    if (firstEnd.run_status !== (Deno.env.get("FRESH_EXPECT") || "completed")) {
      await diagnose();
      throw new Error("FIRST_RUN_NOT_COMPLETED");
    }
    const steps = await web.psql(
      "select position, status, output from bakery.run_steps where run_id = $1 order by position, iteration",
      [first.runId],
    );
    console.log("FIRST_RUN_STEPS=" + JSON.stringify(steps));
    console.log("HARNESS_REPO_LOG=" + await sh(repo, "git", "log", "--oneline", "--all"));
    console.log("BASE_SHA=" + baseSha);
    await Deno.writeTextFile(OUT + "/state.json", JSON.stringify({
      baseUrl: vite.origin,
      sessionCookie: world.clients.producer.cookie ?? "",
      organizationId: world.organizationId,
      taskId: task.id,
      firstRunId: first.runId,
      repositoryId: world.repositoryId,
      baseSha,
      repo,
    }));
    if (Deno.env.get("FRESH_HOLD")) {
      await until("hold released", 900_000, async () => (await fileExists(OUT + "/release")) ? true : undefined);
    }
  } finally {
    if (worker) await stopPresetWorker(worker).catch((e) => console.log("WORKER_STOP_FAILED", String(e)));
    await lease?.release().catch(() => undefined);
    await vite?.stop().catch(() => undefined);
    await stack?.down().catch((e) => console.log("STACK_DOWN_FAILED", String(e)));
    await removePaths([scratch]);
  }
}

main().then(() => console.log("FRESH_DONE"), (error) => {
  console.error("FRESH_FAILED", error);
  Deno.exit(1);
});
