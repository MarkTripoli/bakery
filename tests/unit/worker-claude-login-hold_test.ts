import { assertEquals } from "../helpers/assert.ts";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { AgentDetector } from "../../apps/worker/src/agent-detection.ts";
import {
  createClaudeHarnessExecutor,
  prepareClaudeAuth,
} from "../../apps/worker/src/claude-harness.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import { createReviewerExecutor } from "../../apps/worker/src/reviewer.ts";
import {
  CLAUDE_LOGIN_REFUSED_REASON,
  CLAUDE_LOGIN_STALE_REASON,
  claudeLoginHold,
} from "../../apps/worker/src/claude-login-hold.ts";
import {
  claudeLoginForProbe,
  type ClaudeLoginRenewer,
  ensureClaudeLoginFresh,
} from "../../apps/worker/src/claude-login-renewal.ts";
import { renewClaudeLogin } from "../../apps/worker/src/renew-claude-login.ts";
import {
  type FakeClaudeLogin,
  fakeClaudeLogin,
} from "../helpers/fake-claude-login.ts";
import { makeTempDir } from "../helpers/temp.ts";

const HOUR_MS = 3_600_000;

async function withExpiredLogin(
  body: (
    login: FakeClaudeLogin,
    source: string,
    directory: string,
  ) => Promise<void>,
): Promise<void> {
  const directory = await makeTempDir({ prefix: "bakery-claude-hold-" });
  try {
    const login = await fakeClaudeLogin(directory);
    const source = join(directory, "source");
    await login.signIn(source, Date.now() - 1_000);
    await body(login, source, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function counting(login: FakeClaudeLogin) {
  const count = { attempts: 0 };
  const renewer: ClaudeLoginRenewer = (renewal) => {
    count.attempts += 1;
    return login.renew(renewal);
  };
  return { count, renewer };
}

function credentials(source: string): Promise<string> {
  return readFile(join(source, ".credentials.json"), "utf8");
}

function need(timeLimitMs: number, renewer?: ClaudeLoginRenewer) {
  return { timeLimitMs, signal: new AbortController().signal, renewer };
}

test("a refused renewal holds the step and reports a sign-in is needed", async () => {
  await withExpiredLogin(async (login, source, directory) => {
    await login.revoke(source);
    const before = await credentials(source);
    const stop = new AbortController();
    let reports = 0;
    const started = await prepareClaudeAuth(source, join(directory, "copy"), {
      timeLimitMs: 60_000,
      signal: stop.signal,
      renewer: login.renew,
      pollMs: 10,
      onRefused: () => {
        reports += 1;
        stop.abort();
      },
    }).then(() => true, () => false);
    assertEquals(started, false);
    assertEquals(reports, 1);

    const hold = claudeLoginHold({
      authSourceDir: source,
      timeLimitMs: 60_000,
      renewer: login.renew,
      onRefused: () => {
        reports += 1;
      },
    });
    assertEquals(await hold(), CLAUDE_LOGIN_REFUSED_REASON);
    assertEquals(await hold(), CLAUDE_LOGIN_REFUSED_REASON);
    assertEquals(reports, 2);
    assertEquals(await credentials(source), before);
  });
});

test("detection reports a refused login as signed out without running the agent", async () => {
  await withExpiredLogin(async (login, source) => {
    await login.revoke(source);
    await ensureClaudeLoginFresh(source, need(60_000, login.renew));
    const calls: string[] = [];
    const run = (_target: unknown, args: readonly string[]) => {
      calls.push(args.join(" "));
      return Promise.resolve(
        { kind: "exited", code: 0, firstLine: "2.1.331" } as const,
      );
    };
    const detector = new AgentDetector({
      targets: [{
        agentKey: "claude_code",
        executable: "/opt/agents/claude",
        cwd: source,
        environment: { HOME: source, CLAUDE_CONFIG_DIR: source },
      }],
      acpAgents: [],
      run,
      realSignInRun: run,
      claudeLogin: claudeLoginForProbe,
    });
    await detector.detect("start");
    assertEquals(detector.inventoryComponents()[0]?.signIn, "signed_out");
    assertEquals(calls, ["--version"]);
  });
});

test("detection never runs on a stale login, writable or read-only", async () => {
  await withExpiredLogin(async (_login, source) => {
    assertEquals(await claudeLoginForProbe(source), "stale");
    await chmod(source, 0o500);
    try {
      assertEquals(await claudeLoginForProbe(source), "stale");
    } finally {
      await chmod(source, 0o700);
    }
  });
});

test("a read-only login folder is renewed by the host command, then the step starts", async () => {
  await withExpiredLogin(async (login, source, directory) => {
    const { count, renewer } = counting(login);
    const copy = join(directory, "copy");
    await chmod(source, 0o500);
    try {
      assertEquals(
        await ensureClaudeLoginFresh(source, need(60_000, renewer)),
        "stale",
      );
      assertEquals(count.attempts, 0);
    } finally {
      await chmod(source, 0o700);
    }
    const step = prepareClaudeAuth(source, copy, {
      ...need(60_000),
      pollMs: 10,
    });
    assertEquals((await renewClaudeLogin([source], login.renew)).exitCode, 0);
    await step;
    const copied = JSON.parse(await credentials(copy));
    assertEquals("refreshToken" in copied.claudeAiOauth, false);
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("a login too old for the longest step is held until it is renewed", async () => {
  await withExpiredLogin(async (login, source) => {
    const hold = claudeLoginHold({
      authSourceDir: source,
      timeLimitMs: 60_000,
    });
    assertEquals(await hold(), CLAUDE_LOGIN_STALE_REASON);
    await ensureClaudeLoginFresh(source, need(60_000, login.renew));
    assertEquals(await hold(), undefined);
  });
});

test("a renewed login that is still too short is not renewed again", async () => {
  await withExpiredLogin(async (login, source) => {
    const { count, renewer } = counting(login);
    const long = need(9 * HOUR_MS, renewer);
    assertEquals(await ensureClaudeLoginFresh(source, long), "short");
    assertEquals(await ensureClaudeLoginFresh(source, long), "short");
    assertEquals(count.attempts, 1);
  });
});

test("a changed credentials file clears a refusal", async () => {
  await withExpiredLogin(async (login, source) => {
    await login.revoke(source);
    const short = need(60_000, login.renew);
    assertEquals(await ensureClaudeLoginFresh(source, short), "refused");
    await login.signIn(source, Date.now() - 2_000);
    assertEquals(await ensureClaudeLoginFresh(source, short), "fresh");
  });
});

test("the host command asks for a sign-in only when a person must act", async () => {
  await withExpiredLogin(async (login, source, directory) => {
    const exitCode = async (argv: readonly string[]) =>
      (await renewClaudeLogin(argv, login.renew)).exitCode;
    await login.setOffline(true);
    assertEquals(await exitCode([source]), 75);
    assertEquals(await exitCode([join(directory, "none")]), 3);
    assertEquals(await exitCode([]), 64);
    await writeFile(
      join(source, ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "sk-ant-oat01-SYNTHETIC",
          expiresAt: Date.now() - 1_000,
        },
      }),
    );
    assertEquals(await exitCode([source]), 3);
  });
});

test("the host command asks for a sign-in after a refused renewal", async () => {
  await withExpiredLogin(async (login, source) => {
    await login.revoke(source);
    assertEquals((await renewClaudeLogin([source], login.renew)).exitCode, 3);
  });
});

test("an expired login fails readiness for model and reviewer work", async () => {
  await withExpiredLogin(async (_login, source, directory) => {
    const claude = join(directory, "starting-claude");
    await writeFile(claude, "#!/bin/sh\necho '2.1.0 (Claude Code)'\n");
    await chmod(claude, 0o700);
    const harness = createClaudeHarnessExecutor(
      {
        publishFor: () => {
          throw new Error("UNUSED");
        },
        repositoryFor: () => directory,
        authSourceDir: source,
        claudeExecutable: claude,
      } as Parameters<typeof createClaudeHarnessExecutor>[0],
    );
    const reviewer = createReviewerExecutor(
      {
        inner: {
          supportedActions: [],
          execute: () => Promise.reject(new Error("not delegated")),
        } as unknown as WorkerExecutor,
        repository: directory,
        stateDir: join(directory, "state"),
        claude: { authSourceDir: source, claudeExecutable: claude },
      } as Parameters<typeof createReviewerExecutor>[0],
    );
    for (
      const [executor, checkId] of [
        [harness, "capability:model"],
        [reviewer, "capability:reviewer"],
      ] as const
    ) {
      const check = (await executor.readinessChecks!()).find((found) =>
        found.checkId === checkId
      );
      assertEquals(
        [check?.status, check?.reason],
        ["fail", CLAUDE_LOGIN_STALE_REASON],
      );
    }
  });
});
