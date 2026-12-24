import { assertEquals } from "../helpers/assert.ts";
import { execFile, spawn } from "node:child_process";
import {
  chmod,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { prepareClaudeAuth } from "../../apps/worker/src/claude-harness.ts";
import {
  type ClaudeLoginNeed,
  ensureClaudeLoginFresh,
} from "../../apps/worker/src/claude-login-renewal.ts";
import { runClaudeStructuredCall } from "../../apps/worker/src/claude-structured-call.ts";
import {
  type FakeClaudeLogin,
  fakeClaudeLogin,
} from "../helpers/fake-claude-login.ts";
import { makeTempDir } from "../helpers/temp.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";

async function withDirectory(
  body: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await makeTempDir({ prefix: "bakery-claude-renewal-" });
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true });
  }
}

function runCli(executable: string, configDirectory: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [executable],
      { env: { CLAUDE_CONFIG_DIR: configDirectory } },
      (error) => resolve(error === null),
    );
  });
}

async function withExpiredLogin(
  body: (
    login: FakeClaudeLogin,
    source: string,
    directory: string,
  ) => Promise<void>,
): Promise<void> {
  await withDirectory(async (directory) => {
    const login = await fakeClaudeLogin(directory);
    const source = join(directory, "source");
    await login.signIn(source, Date.now() - 1_000);
    await body(login, source, directory);
  });
}

function need(
  login: FakeClaudeLogin,
  overrides: Partial<ClaudeLoginNeed> = {},
): ClaudeLoginNeed {
  return {
    timeLimitMs: 60_000,
    signal: new AbortController().signal,
    renewer: login.renew,
    ...overrides,
  };
}

function credentials(source: string): Promise<string> {
  return readFile(join(source, ".credentials.json"), "utf8");
}

function startRenewingProcess(
  source: string,
  executable: string,
  mode: "renew" | "hang-before-renewal" | "hang-after-renewal",
) {
  const script = new URL(
    "../helpers/claude-login-renewal.child.ts",
    import.meta.url,
  ).pathname;
  const child = spawn(process.execPath, [script, source, executable, mode], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  const said = (line: string) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (output.includes(`${line}\n`)) resolve();
      };
      child.stdout.on("data", (chunk) => {
        output += String(chunk);
        check();
      });
      child.once("close", () => reject(new Error(`ended without ${line}`)));
      check();
    });
  const closed = new Promise<string>((resolve) =>
    child.once("close", () => resolve(output.trim()))
  );
  return { child, said, closed };
}

async function killWhileHoldingTheLock(
  source: string,
  executable: string,
  mode: "hang-before-renewal" | "hang-after-renewal",
): Promise<void> {
  const holder = startRenewingProcess(source, executable, mode);
  await holder.said("held");
  holder.child.kill("SIGKILL");
  await holder.closed;
}

test("two steps starting on an expired login renew it once", async () => {
  await withExpiredLogin(async (login, source, directory) => {
    const executable = join(directory, "fake-claude-step");
    await writeFile(
      executable,
      `#!/bin/sh\ncp "$CLAUDE_CONFIG_DIR/.credentials.json" '${directory}'/step.$$\nexit 1\n`,
    );
    await chmod(executable, 0o755);
    const step = (name: string) =>
      runClaudeStructuredCall(
        localAssignment(),
        {
          authSourceDir: source,
          claudeExecutable: executable,
          loginRenewer: login.renew,
          stateDir: join(directory, name),
        },
        {
          cwd: directory,
          prompt: "Answer.",
          jsonSchema: {},
          tools: "",
          effort: "low",
          timeLimitMs: 5_000,
          signal: new AbortController().signal,
        },
      );
    await Promise.all([step("first"), step("second")]);
    const copies = (await readdir(directory)).filter((name) =>
      name.startsWith("step.")
    );
    assertEquals(copies.length, 2);
    for (const name of copies) {
      const copy = JSON.parse(await readFile(join(directory, name), "utf8"));
      assertEquals(copy.claudeAiOauth.expiresAt > Date.now(), true);
      assertEquals("refreshToken" in copy.claudeAiOauth, false);
    }
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("two worker processes sharing a folder renew its login once", async () => {
  await withExpiredLogin(async (login, source) => {
    const workers = [1, 2].map(() =>
      startRenewingProcess(source, login.executable, "renew")
    );
    assertEquals(
      await Promise.all(workers.map((worker) => worker.closed)),
      ["fresh", "fresh"],
    );
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("a process killed while holding the lock does not block renewal", async () => {
  await withExpiredLogin(async (login, source) => {
    await killWhileHoldingTheLock(
      source,
      login.executable,
      "hang-before-renewal",
    );
    assertEquals(await ensureClaudeLoginFresh(source, need(login)), "fresh");
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("a renewal left unsaved by a killed process is recovered", async () => {
  await withExpiredLogin(async (login, source) => {
    await killWhileHoldingTheLock(
      source,
      login.executable,
      "hang-after-renewal",
    );
    assertEquals(await login.accepts(source), false);
    assertEquals(await ensureClaudeLoginFresh(source, need(login)), "fresh");
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("a failure between writing and renaming leaves the old file intact", async () => {
  await withExpiredLogin(async (login, source) => {
    const before = await credentials(source);
    const failing = need(login, {
      beforeRename: () => {
        throw new Error("disk failed");
      },
    });
    assertEquals(await ensureClaudeLoginFresh(source, failing), "stale");
    assertEquals(await credentials(source), before);
    assertEquals(
      (await readdir(source)).filter((name) => name.endsWith(".tmp")),
      [],
    );
    assertEquals(await ensureClaudeLoginFresh(source, need(login)), "fresh");
    assertEquals(await login.renewals(), 1);
    assertEquals(await login.accepts(source), true);
  });
});

test("saving a renewed login keeps the other keys in the file", async () => {
  await withExpiredLogin(async (login, source) => {
    const document = JSON.parse(await credentials(source));
    document.mcpOAuth = { server: "kept" };
    document.claudeAiOauth.subscriptionType = "max";
    await writeFile(
      join(source, ".credentials.json"),
      JSON.stringify(document),
    );
    assertEquals(await ensureClaudeLoginFresh(source, need(login)), "fresh");
    const saved = JSON.parse(await credentials(source));
    assertEquals(saved.mcpOAuth, { server: "kept" });
    assertEquals(saved.claudeAiOauth.subscriptionType, "max");
  });
});

test("a refused renewal leaves the file unchanged and is not repeated", async () => {
  await withExpiredLogin(async (login, source) => {
    await login.revoke(source);
    const before = await credentials(source);
    let attempts = 0;
    const counted = need(login, {
      renewer: (renewal) => {
        attempts += 1;
        return login.renew(renewal);
      },
    });
    assertEquals(await ensureClaudeLoginFresh(source, counted), "refused");
    assertEquals(await ensureClaudeLoginFresh(source, counted), "refused");
    assertEquals(attempts, 1);
    assertEquals(await credentials(source), before);
  });
});

test("an unreachable login service keeps the login and backs off", async () => {
  await withExpiredLogin(async (login, source) => {
    await login.setOffline(true);
    const before = await credentials(source);
    let clock = Date.now();
    let attempts = 0;
    const timed = need(login, {
      now: () => clock,
      renewer: (renewal) => {
        attempts += 1;
        return login.renew(renewal);
      },
    });
    const after = async (milliseconds: number) => {
      clock += milliseconds;
      assertEquals(
        await ensureClaudeLoginFresh(source, timed),
        "unreachable",
      );
      return attempts;
    };
    assertEquals(await after(0), 1);
    assertEquals(await after(29_000), 1);
    assertEquals(await after(1_000), 2);
    assertEquals(await after(59_000), 2);
    assertEquals(await after(1_000), 3);
    assertEquals(await credentials(source), before);
  });
});

test("a folder that cannot be written is never renewed", async () => {
  await withExpiredLogin(async (login, source) => {
    await chmod(source, 0o500);
    try {
      assertEquals(await ensureClaudeLoginFresh(source, need(login)), "stale");
      assertEquals(await login.renewals(), 0);
    } finally {
      await chmod(source, 0o700);
    }
  });
});

test("the fake login service retires a refresh token once it is used", async () => {
  await withDirectory(async (directory) => {
    const login = await fakeClaudeLogin(directory);
    const source = join(directory, "source");
    await login.signIn(source, Date.now() - 1_000);
    const stale = await readFile(join(source, ".credentials.json"), "utf8");
    assertEquals(await runCli(login.executable, source), true);
    assertEquals(await login.accepts(source), true);
    await writeFile(join(source, ".credentials.json"), stale);
    assertEquals(await login.accepts(source), false);
    assertEquals(await runCli(login.executable, source), false);
    assertEquals(await login.renewals(), 1);
  });
});

test("a step that outlives the login cannot retire it from its private copy", async () => {
  await withDirectory(async (directory) => {
    const login = await fakeClaudeLogin(directory);
    const source = join(directory, "source");
    const copy = join(directory, "copy");
    await login.signIn(source, Date.now() - 1_000);
    await prepareClaudeAuth(source, copy);
    await runCli(login.executable, copy);
    await rm(copy, { recursive: true });
    assertEquals(await login.renewals(), 0);
    assertEquals(await login.accepts(source), true);
  });
});

test("the copy for a structured call has no refresh token", async () => {
  await withDirectory(async (directory) => {
    const login = await fakeClaudeLogin(directory);
    const source = join(directory, "source");
    await login.signIn(source, Date.now() + 3_600_000);
    const observed = join(directory, "observed.json");
    const executable = join(directory, "fake-claude-observer");
    await writeFile(
      executable,
      `#!/bin/sh\ncat "$CLAUDE_CONFIG_DIR/.credentials.json" > '${observed}'\nexit 1\n`,
    );
    await chmod(executable, 0o755);
    await runClaudeStructuredCall(
      localAssignment(),
      {
        authSourceDir: source,
        claudeExecutable: executable,
        stateDir: join(directory, "state"),
      },
      {
        cwd: directory,
        prompt: "Answer.",
        jsonSchema: {},
        tools: "",
        effort: "low",
        timeLimitMs: 5_000,
        signal: new AbortController().signal,
      },
    );
    const copied = JSON.parse(await readFile(observed, "utf8"));
    assertEquals(Object.keys(copied.claudeAiOauth).sort(), [
      "accessToken",
      "expiresAt",
    ]);
  });
});
