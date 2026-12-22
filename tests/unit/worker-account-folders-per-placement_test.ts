import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertFalse,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from "../helpers/assert.ts";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AccountFolders,
  type ProviderPlacement,
} from "../../apps/worker/src/account-folders.ts";
import {
  AgentDetector,
  type AgentProbeTarget,
  type AgentProgramRunner,
} from "../../apps/worker/src/agent-detection.ts";
import {
  accountSourceDir,
  redactionSourceDir,
  rememberPerAttempt,
} from "../../apps/worker/src/model-key.ts";
import type { AttemptProof } from "../../apps/worker/src/client.ts";
import { createReviewerExecutor } from "../../apps/worker/src/reviewer.ts";
import { createClaudeHarnessExecutor } from "../../apps/worker/src/claude-harness.ts";
import { createClaudeJudgeTransport } from "../../apps/worker/src/bounded-judge.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const CLAUDE_A = "0b1c2d3e-0000-4000-8000-00000000000a";
const CLAUDE_B = "0b1c2d3e-0000-4000-8000-00000000000b";
const CODEX_A = "0b1c2d3e-0000-4000-8000-00000000000c";
const CODEX_B = "0b1c2d3e-0000-4000-8000-00000000000d";
const STRANGER = "0b1c2d3e-0000-4000-8000-0000000000ff";

type Call = { agentKey: string; args: string; environment: unknown };

function target(agentKey: AgentProbeTarget["agentKey"]): AgentProbeTarget {
  return {
    agentKey,
    executable: `/opt/agents/${agentKey}`,
    cwd: "/srv/agent-workspace",
    environment: { HOME: "/home/someone" },
  };
}

function placement(
  id: string,
  agentKey: ProviderPlacement["agentKey"],
  signedOut = false,
): ProviderPlacement {
  return { id, agentKey, authGeneration: 1, enabled: true, signedOut };
}

function recorder(signedIn: ReadonlySet<string> = new Set()) {
  const calls: Call[] = [];
  const run: AgentProgramRunner = (probe, args) => {
    calls.push({
      agentKey: probe.agentKey,
      args: args.join(","),
      environment: probe.environment,
    });
    const folder = Object.values(probe.environment).find((value) =>
      typeof value === "string" && signedIn.has(value)
    );
    return Promise.resolve({
      kind: "exited",
      code: folder === undefined ? 1 : 0,
      firstLine: null,
    });
  };
  return { run, calls };
}

async function withStateDir(body: (stateDir: string) => Promise<void>) {
  const stateDir = await mkdtemp(join(tmpdir(), "bakery-accounts-"));
  try {
    await body(stateDir);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

test("each placement gets its own private folder under accounts/<agent>/<placement>", async () => {
  await withStateDir(async (stateDir) => {
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code"), target("codex")],
      run: recorder().run,
    });
    assert(
      await folders.apply([
        placement(CLAUDE_A, "claude_code"),
        placement(CLAUDE_B, "claude_code"),
        placement(CODEX_A, "codex"),
      ]),
    );
    for (
      const path of [
        join(stateDir, "accounts", "claude_code", CLAUDE_A),
        join(stateDir, "accounts", "claude_code", CLAUDE_B),
        join(stateDir, "accounts", "codex", CODEX_A),
      ]
    ) {
      const info = await stat(path);
      assert(info.isDirectory());
      assertEquals(info.mode & 0o777, 0o700);
    }
    assertFalse(
      await folders.apply([
        placement(CLAUDE_A, "claude_code"),
        placement(CLAUDE_B, "claude_code"),
        placement(CODEX_A, "codex"),
      ]),
    );
  });
});

test("sign out logs the agent out inside the placement folder, then removes only that folder", async () => {
  await withStateDir(async (stateDir) => {
    const home = join(stateDir, "default-claude-home");
    await mkdir(home);
    await writeFile(join(home, ".credentials.json"), "{}");
    const { run, calls } = recorder();
    const folders = new AccountFolders({
      stateDir,
      agents: [{
        ...target("claude_code"),
        environment: { HOME: "/home/someone", CLAUDE_CONFIG_DIR: home },
      }],
      run,
    });
    await folders.apply([
      placement(CLAUDE_A, "claude_code"),
      placement(CLAUDE_B, "claude_code"),
    ]);
    assert(
      await folders.apply([
        placement(CLAUDE_A, "claude_code", true),
        placement(CLAUDE_B, "claude_code"),
      ]),
    );
    const folderA = join(stateDir, "accounts", "claude_code", CLAUDE_A);
    assertEquals(calls, [{
      agentKey: "claude_code",
      args: "auth,logout",
      environment: { HOME: "/home/someone", CLAUDE_CONFIG_DIR: folderA },
    }]);
    assertFalse(await isDir(folderA));
    assert(await isDir(join(stateDir, "accounts", "claude_code", CLAUDE_B)));
    assert(await isDir(home));
    assertEquals(
      (await stat(join(home, ".credentials.json"))).isFile(),
      true,
    );
  });
});

test("a folder whose placement is gone is logged out and removed; other names are left alone", async () => {
  await withStateDir(async (stateDir) => {
    const { run, calls } = recorder();
    const folders = new AccountFolders({
      stateDir,
      agents: [target("codex")],
      run,
    });
    await mkdir(join(stateDir, "accounts", "codex", STRANGER), {
      recursive: true,
    });
    await mkdir(join(stateDir, "accounts", "codex", "keep-me"));
    await folders.apply([placement(CODEX_A, "codex")]);
    assertFalse(await isDir(join(stateDir, "accounts", "codex", STRANGER)));
    assert(await isDir(join(stateDir, "accounts", "codex", "keep-me")));
    assertEquals(calls.map((call) => call.args), ["logout"]);
  });
});

test("folder names outside the account root or not placement ids are refused", () => {
  const folders = new AccountFolders({ stateDir: "/var/bakery", agents: [] });
  assertThrows(
    () => folders.folderOf("claude_code", "../../etc"),
    Error,
    "ACCOUNT_FOLDER_NAME_INVALID",
  );
  assertThrows(
    () => folders.folderOf("nope" as "codex", CODEX_A),
    Error,
    "ACCOUNT_FOLDER_NAME_INVALID",
  );
});

test("sync reads placements from the server and reports a change once", async () => {
  await withStateDir(async (stateDir) => {
    let reads = 0;
    const folders = new AccountFolders({
      stateDir,
      agents: [target("codex")],
      run: recorder().run,
      placements: () => {
        reads += 1;
        return Promise.resolve({ placements: [placement(CODEX_A, "codex")] });
      },
    });
    const signal = new AbortController().signal;
    assert(await folders.sync(signal));
    assertFalse(await folders.sync(signal));
    assertEquals(reads, 2);
  });
});

test("sign-in is read per placement folder: one signed-in placement makes the agent signed in", async () => {
  await withStateDir(async (stateDir) => {
    const folderB = join(stateDir, "accounts", "claude_code", CLAUDE_B);
    const probe = recorder(new Set([folderB]));
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: probe.run,
    });
    await folders.apply([
      placement(CLAUDE_A, "claude_code"),
      placement(CLAUDE_B, "claude_code"),
    ]);
    const targets = folders.signInTargets("claude_code") ?? [];
    assertEquals(
      targets.map((each) => each.environment.CLAUDE_CONFIG_DIR),
      [join(stateDir, "accounts", "claude_code", CLAUDE_A), folderB],
    );
    assertEquals(folders.signInTargets("codex"), null);

    const signedIn = new Set([folderB]);
    const run: AgentProgramRunner = (each, args) =>
      Promise.resolve(
        args.includes("--version")
          ? { kind: "exited", code: 0, firstLine: "2.1.0 (Claude Code)" }
          : {
            kind: "exited",
            code: signedIn.has(String(each.environment.CLAUDE_CONFIG_DIR))
              ? 0
              : 1,
            firstLine: null,
          },
      );
    const detector = new AgentDetector({
      targets: [target("claude_code")],
      placementTargets: (agentKey) => folders.signInTargets(agentKey),
      run,
    });
    await detector.detect("start");
    const claude = detector.inventoryComponents().find((component) =>
      component.componentKey.includes("claude")
    );
    assertEquals(claude?.signIn, "signed_in");
    signedIn.clear();
    await detector.detect("refresh");
    const after = detector.inventoryComponents().find((component) =>
      component.componentKey.includes("claude")
    );
    assertEquals(after?.signIn, "signed_out");
    await detector.stop();
  });
});

const ASSIGNMENT = { attemptId: "attempt-1" } as unknown as JobAssignment;

test("a job runs in the folder of the placement the server names for its attempt", async () => {
  await withStateDir(async (stateDir) => {
    const asked: JobAssignment[] = [];
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code"), target("codex")],
      run: recorder().run,
      attemptPlacement: (assignment) => {
        asked.push(assignment);
        return Promise.resolve(CLAUDE_B);
      },
    });
    await folders.apply([
      placement(CLAUDE_A, "claude_code"),
      placement(CLAUDE_B, "claude_code"),
    ]);
    assertEquals(
      await folders.accountHomeFor("claude_code", ASSIGNMENT),
      join(stateDir, "accounts", "claude_code", CLAUDE_B),
    );
    assertEquals(asked, [ASSIGNMENT]);
    assertEquals(await folders.accountHomeFor("codex", ASSIGNMENT), null);
  });
});

test("a job whose starter has no usable placement here does not fall back to another folder or the default home", async () => {
  await withStateDir(async (stateDir) => {
    let chosen: string | null = null;
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: recorder().run,
      attemptPlacement: () => Promise.resolve(chosen),
    });
    await folders.apply([
      placement(CLAUDE_A, "claude_code"),
      placement(CLAUDE_B, "claude_code", true),
    ]);
    await assertRejects(
      () => folders.accountHomeFor("claude_code", ASSIGNMENT),
      Error,
      "ACCOUNT_FOLDER_NO_PERMITTED_ACCOUNT",
    );
    chosen = CLAUDE_B;
    await assertRejects(
      () => folders.accountHomeFor("claude_code", ASSIGNMENT),
      Error,
      "ACCOUNT_FOLDER_NO_PERMITTED_ACCOUNT",
    );
    chosen = STRANGER;
    await assertRejects(
      () => folders.accountHomeFor("claude_code", ASSIGNMENT),
      Error,
      "ACCOUNT_FOLDER_NO_PERMITTED_ACCOUNT",
    );
    const source = accountSourceDir(
      (assignment) => folders.accountHomeFor("claude_code", assignment),
      ASSIGNMENT,
      "/home/someone/.claude",
      "CLAUDE_HARNESS_AUTH_UNAVAILABLE",
    );
    await assertRejects(source, Error, "CLAUDE_HARNESS_AUTH_UNAVAILABLE");
  });
});

test("the harness reads auth from the placement folder; only a machine with no placements uses the default home", async () => {
  await withStateDir(async (stateDir) => {
    const folders = new AccountFolders({
      stateDir,
      agents: [target("codex")],
      run: recorder().run,
      attemptPlacement: () => Promise.resolve(CODEX_A),
    });
    const resolve = (assignment: JobAssignment) =>
      folders.accountHomeFor("codex", assignment);
    await folders.apply([]);
    assertEquals(
      await accountSourceDir(
        resolve,
        ASSIGNMENT,
        "/home/someone/.codex",
        "X",
      )(),
      "/home/someone/.codex",
    );
    await folders.apply([placement(CODEX_A, "codex")]);
    assertEquals(
      await accountSourceDir(
        resolve,
        ASSIGNMENT,
        "/home/someone/.codex",
        "X",
      )(),
      join(stateDir, "accounts", "codex", CODEX_A),
    );
  });
});

test("an agent's default home is never read, written or logged out by a job, the reviewer or the judge, even when it is signed in", async () => {
  await withStateDir(async (stateDir) => {
    const home = join(stateDir, "default-codex-home");
    await mkdir(home);
    await writeFile(join(home, "auth.json"), "{}");
    const before = (await stat(join(home, "auth.json"))).mtimeMs;
    const probe = recorder(new Set([home]));
    const agent = {
      ...target("codex"),
      environment: { HOME: "/home/someone", CODEX_HOME: home },
    };
    const folders = new AccountFolders({
      stateDir,
      agents: [agent],
      run: probe.run,
      attemptPlacement: () => Promise.resolve(CODEX_A),
    });
    await folders.apply([placement(CODEX_A, "codex")]);
    const folder = join(stateDir, "accounts", "codex", CODEX_A);
    assertEquals(await folders.accountHomeFor("codex", ASSIGNMENT), folder);
    assertEquals(
      (folders.signInTargets("codex") ?? []).map((each) =>
        each.environment.CODEX_HOME
      ),
      [folder],
    );
    await folders.apply([placement(CODEX_A, "codex", true)]);
    await folders.apply([]);
    for (const call of probe.calls) {
      assertFalse(JSON.stringify(call.environment).includes(home));
    }
    assert(await isDir(home));
    assertEquals((await stat(join(home, "auth.json"))).mtimeMs, before);

    const claudeHome = join(stateDir, "default-claude-home");
    await mkdir(claudeHome);
    const homeSecret = "default-home-secret-0123456789abcdef";
    await writeFile(
      join(claudeHome, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: homeSecret } }),
    );
    let chosen: string | null = CLAUDE_A;
    const claudeFolders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: recorder().run,
      attemptPlacement: () => Promise.resolve(chosen),
    });
    await claudeFolders.apply([placement(CLAUDE_A, "claude_code")]);
    const folderSecret = "placement-folder-secret-0123456789abcdef";
    await writeFile(
      join(stateDir, "accounts", "claude_code", CLAUDE_A, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: folderSecret } }),
    );
    const accountHomeFor = (assignment: JobAssignment) =>
      claudeFolders.accountHomeFor("claude_code", assignment);
    const reviewer = createReviewerExecutor(
      {
        inner: {
          supportedActions: [],
          execute: () => Promise.reject(new Error("not delegated")),
        } as unknown as WorkerExecutor,
        repository: "/nonexistent-repository",
        stateDir: "/nonexistent-state",
        claude: { authSourceDir: claudeHome, accountHomeFor },
      } as Parameters<typeof createReviewerExecutor>[0],
    );
    const review = {
      ...ASSIGNMENT,
      action: "review.independent",
    } as JobAssignment;
    assertEquals(await reviewer.credentialRedactionSecrets?.(review), [
      folderSecret,
    ]);
    const judge = createClaudeJudgeTransport({
      authSourceDir: claudeHome,
      accountHomeFor,
      claudeExecutable: join(stateDir, "no-claude-here"),
    });
    const judgeCall = {
      assignment: ASSIGNMENT,
      prompt: "score",
      answerSchema: {},
      maxOutputTokens: 16,
      timeLimitMs: 1_000,
      signal: new AbortController().signal,
    };
    const credentialsUnavailable = {
      kind: "unavailable",
      reason: "Claude Code credentials are unavailable to the worker",
    } as const;
    assertNotEquals(
      await judge(judgeCall).catch(() => "spawned"),
      credentialsUnavailable,
    );

    chosen = null;
    await assertRejects(
      async () => await reviewer.credentialRedactionSecrets?.(review),
      Error,
      "ACCOUNT_FOLDER_NO_PERMITTED_ACCOUNT",
    );
    assertEquals(await judge(judgeCall), credentialsUnavailable);
  });
});

test("the model and reviewer readiness checks read the placement folders, never a signed-in default home", async () => {
  await withStateDir(async (stateDir) => {
    const claudeHome = join(stateDir, "default-claude-home");
    await mkdir(claudeHome);
    await writeFile(join(claudeHome, ".credentials.json"), "{}");
    const before = (await stat(join(claudeHome, ".credentials.json"))).mtimeMs;
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: recorder().run,
    });
    const accountHomes = () => folders.readinessHomes("claude_code");
    const startingClaude = join(stateDir, "starting-claude");
    await writeFile(startingClaude, "#!/bin/sh\necho '2.1.0 (Claude Code)'\n");
    await chmod(startingClaude, 0o700);
    const harness = createClaudeHarnessExecutor(
      {
        publishFor: () => {
          throw new Error("UNUSED");
        },
        repositoryFor: () => stateDir,
        authSourceDir: claudeHome,
        accountHomes,
        claudeExecutable: startingClaude,
      } as Parameters<typeof createClaudeHarnessExecutor>[0],
    );
    const reviewer = createReviewerExecutor(
      {
        inner: {
          supportedActions: [],
          execute: () => Promise.reject(new Error("not delegated")),
        } as unknown as WorkerExecutor,
        repository: "/nonexistent-repository",
        stateDir: "/nonexistent-state",
        claude: {
          authSourceDir: claudeHome,
          accountHomes,
          claudeExecutable: join(stateDir, "no-claude-here"),
        },
      } as Parameters<typeof createReviewerExecutor>[0],
    );
    const modelCheck = async () =>
      (await harness.readinessChecks!()).find((check) =>
        check.checkId === "capability:model"
      )?.status;
    const reviewerStatus = async () =>
      (await reviewer.readinessChecks!()).find((check) =>
        check.checkId === "capability:reviewer"
      )?.status;

    await folders.apply([]);
    assertEquals(await modelCheck(), "pass");
    assertNotEquals(await reviewerStatus(), "not_applicable");

    await folders.apply([
      placement(CLAUDE_A, "claude_code"),
      placement(CLAUDE_B, "claude_code", true),
    ]);
    assertEquals(await modelCheck(), "fail");
    assertEquals(await reviewerStatus(), "not_applicable");

    await writeFile(
      join(stateDir, "accounts", "claude_code", CLAUDE_A, ".credentials.json"),
      "{}",
    );
    assertEquals(await modelCheck(), "pass");
    assertNotEquals(await reviewerStatus(), "not_applicable");
    assertEquals(
      (await stat(join(claudeHome, ".credentials.json"))).mtimeMs,
      before,
    );
  });
});

test("a job claimed before the first sync reads the placements first, never the default home", async () => {
  await withStateDir(async (stateDir) => {
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: recorder().run,
      placements: () =>
        Promise.resolve({ placements: [placement(CLAUDE_A, "claude_code")] }),
      attemptPlacement: () => Promise.resolve(CLAUDE_A),
    });
    assertEquals(folders.readinessHomes("claude_code"), []);
    assertEquals(folders.signInTargets("claude_code"), []);
    assertEquals(
      await folders.accountHomeFor(
        "claude_code",
        { attemptId: "attempt-1" } as unknown as JobAssignment,
      ),
      join(stateDir, "accounts", "claude_code", CLAUDE_A),
    );
  });
});

test("a job refuses to run when the placements cannot be read before the first sync", async () => {
  await withStateDir(async (stateDir) => {
    const folders = new AccountFolders({
      stateDir,
      agents: [target("claude_code")],
      run: recorder().run,
      placements: () => Promise.reject(new Error("offline")),
      attemptPlacement: () => Promise.resolve(CLAUDE_A),
    });
    await assertRejects(
      () =>
        folders.accountHomeFor(
          "claude_code",
          { attemptId: "attempt-1" } as unknown as JobAssignment,
        ),
      Error,
      "ACCOUNT_FOLDER_PLACEMENTS_UNAVAILABLE",
    );
    assertEquals(folders.readinessHomes("claude_code"), []);
  });
});

test("a placement lookup that fails during redaction fails the redaction instead of leaving it without secrets", async () => {
  await withStateDir(async (stateDir) => {
    const folders = new AccountFolders({
      stateDir,
      agents: [target("codex")],
      run: recorder().run,
      attemptPlacement: () =>
        Promise.reject(new Error("PLACEMENT_LOOKUP_FAILED")),
    });
    await folders.apply([placement(CODEX_A, "codex")]);
    await assertRejects(
      () =>
        redactionSourceDir(
          (assignment) => folders.accountHomeFor("codex", assignment),
          ASSIGNMENT,
          "/home/someone/.codex",
        ),
      Error,
      "PLACEMENT_LOOKUP_FAILED",
    );
  });
});

test("redaction and credentials resolve one placement per attempt", async () => {
  await withStateDir(async (stateDir) => {
    const answers = [CODEX_A, CODEX_B];
    let lookups = 0;
    const placements = rememberPerAttempt(() => {
      lookups += 1;
      return Promise.resolve(answers.shift() ?? null);
    });
    const proof = { fence: 1 } as unknown as AttemptProof;
    const folders = new AccountFolders({
      stateDir,
      agents: [target("codex")],
      run: recorder().run,
      attemptPlacement: (assignment) =>
        placements.read(assignment.attemptId, proof),
    });
    await folders.apply([
      placement(CODEX_A, "codex"),
      placement(CODEX_B, "codex"),
    ]);
    const resolve = (assignment: JobAssignment) =>
      folders.accountHomeFor("codex", assignment);
    const redacted = await redactionSourceDir(
      resolve,
      ASSIGNMENT,
      "/home/someone/.codex",
    );
    const used = await accountSourceDir(
      resolve,
      ASSIGNMENT,
      "/home/someone/.codex",
      "X",
    )();
    assertEquals(redacted, used);
    assertEquals(lookups, 1);
    placements.forget(ASSIGNMENT.attemptId);
    assertEquals(
      await redactionSourceDir(resolve, ASSIGNMENT, "/home/someone/.codex"),
      join(stateDir, "accounts", "codex", CODEX_B),
    );
  });
});
