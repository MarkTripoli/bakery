import { assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { prepareClaudeAuth } from "../../apps/worker/src/claude-harness.ts";
import { runClaudeStructuredCall } from "../../apps/worker/src/claude-structured-call.ts";
import { fakeClaudeLogin } from "../helpers/fake-claude-login.ts";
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
