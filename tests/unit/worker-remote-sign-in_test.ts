import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import {
  generateSignInKeyPair,
  openSignInCode,
  sealSignInCode,
} from "../../packages/contracts/src/sign-in-code.ts";
import {
  backUpCredential,
  CODEX_DEVICE_PAGE,
  deviceCodeIn,
  isAllowedSignInLink,
  linkWithoutDeviceCode,
  printedLinks,
  restorePendingCredentials,
  resultOfExit,
  type SignInAssignment,
  SignInAttempts,
  type SignInReport,
} from "../../apps/worker/src/sign-in-attempts.ts";
import {
  plainTerminalText,
  SIGN_IN_MARKER_VARIABLE,
  signInEnvironment,
  SignInSupport,
} from "../../apps/worker/src/sign-in-login.ts";
import { SCRIPT_EXECUTABLE } from "../../apps/worker/src/script-executable.ts";
import {
  FAKE_CLAUDE_LINK,
  FAKE_CODEX_LINK,
  type FakeLoginBehaviour,
  fakeSignInLogin,
} from "../helpers/fake-sign-in-login.ts";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";

const NO_SCRIPT = process.platform !== "linux" ||
  !existsSync(SCRIPT_EXECUTABLE);
const NOT_LINUX = process.platform !== "linux";
const CLAUDE_CODE = "made-up-claude-code#state";
const DEVICE_CODE = "MADE-UPCODE";

async function until<T>(
  read: () => T | undefined | Promise<T | undefined>,
): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
}

function alive(pid: number): boolean {
  return spawnSync("/usr/bin/kill", ["-0", String(pid)], { stdio: "ignore" })
    .status === 0;
}

async function world(
  agentKey: "claude_code" | "codex",
  behaviour: FakeLoginBehaviour = {},
) {
  const fake = await fakeSignInLogin(agentKey, {
    acceptedCode: CLAUDE_CODE,
    deviceCode: DEVICE_CODE,
    ...behaviour,
  });
  const browser = await generateSignInKeyPair();
  const assignment: SignInAssignment = {
    authAttemptId: crypto.randomUUID(),
    bindingId: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    personId: crypto.randomUUID(),
    agentKey,
    flow: agentKey === "codex" ? "remote_device" : "remote_browser",
    state: "pending",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    browserPublicKey: browser.publicKey,
    codeWaiting: false,
  };
  const reports: SignInReport[] = [];
  let listed: SignInAssignment[] = [assignment];
  let envelope:
    | Awaited<ReturnType<typeof sealSignInCode>>
    | undefined;
  const attempts = new SignInAttempts({
    stateDir: fake.stateDir,
    server: {
      openSignInAttempts: () => Promise.resolve({ attempts: listed }),
      claimSignInCode: () => Promise.resolve({ codeEnvelope: envelope! }),
      reportSignIn: (_id, report) => {
        reports.push(report);
        return Promise.resolve();
      },
    },
    folders: {
      sync: () => Promise.resolve(false),
      targetFor: () => fake.target,
    },
  });
  const binding = {
    authAttemptId: assignment.authAttemptId,
    workerHostId: assignment.workerHostId,
    personId: assignment.personId,
  };
  const report = <P extends SignInReport["phase"]>(phase: P) =>
    until(() =>
      reports.find((entry): entry is Extract<SignInReport, { phase: P }> =>
        entry.phase === phase
      )
    );
  return {
    fake,
    browser,
    binding,
    assignment,
    attempts,
    reports,
    report,
    cancel: async () => {
      listed = [];
      await attempts.pollOnce();
    },
    sendCode: async (code: string) => {
      const ready = await report("link_ready");
      envelope = await sealSignInCode(
        "to_machine",
        binding,
        ready.workerPublicKey!,
        code,
      );
      listed = [{
        ...assignment,
        state: "challenge_issued",
        codeWaiting: true,
      }];
      await attempts.pollOnce();
    },
    end: async () => {
      await attempts.stop();
      await fake.remove();
    },
  };
}

test("a sign-in link is accepted only on https, the default port and a listed host", () => {
  assert(isAllowedSignInLink("claude_code", FAKE_CLAUDE_LINK));
  assert(isAllowedSignInLink("codex", FAKE_CODEX_LINK));
  for (
    const link of [
      "http://claude.ai/oauth",
      "https://claude.ai:8443/oauth",
      "https://user@claude.ai/oauth",
      "https://claude.ai.example.com/oauth",
      "https://evil.claude.ai/oauth",
      "https://auth.openai.com/codex/device",
      "not a link",
    ]
  ) assertFalse(isAllowedSignInLink("claude_code", link), link);
});

test("a link that carries the device code is replaced by the fixed device page", () => {
  for (
    const link of [
      `${FAKE_CODEX_LINK}?user_code=${DEVICE_CODE}`,
      `${FAKE_CODEX_LINK}#madeupcode`,
      `${FAKE_CODEX_LINK}/MADE%252DUPCODE`,
    ]
  ) assertEquals(linkWithoutDeviceCode(link, DEVICE_CODE), CODEX_DEVICE_PAGE);
  assertEquals(
    linkWithoutDeviceCode(FAKE_CODEX_LINK, DEVICE_CODE),
    FAKE_CODEX_LINK,
  );
});

test("terminal escapes are removed and only finished lines are read", () => {
  const escape = "\u001b";
  const raw = `${escape}[1mOpen${escape}[0m${escape}[1C${FAKE_CLAUDE_LINK}\r\n`;
  assertEquals(printedLinks(plainTerminalText(raw), false), [
    FAKE_CLAUDE_LINK,
  ]);
  assertEquals(printedLinks("https://claude.ai/oau", false), []);
  assertEquals(deviceCodeIn(`code:\n${DEVICE_CODE}\n`), DEVICE_CODE);
  assertEquals(deviceCodeIn(`code:\n${DEVICE_CODE}`), null);
});

test("the login's exit decides the result", () => {
  const exit = {
    code: 1,
    codeSent: false,
    linkReported: true,
    linkRefused: false,
  };
  assertEquals(resultOfExit({ ...exit, code: 0 }), "probe");
  assertEquals(resultOfExit({ ...exit, codeSent: true }), "code_refused");
  assertEquals(resultOfExit(exit), "command_failed");
  assertEquals(resultOfExit({ ...exit, linkRefused: true }), "link_refused");
});

test("the login gets a clean environment with its attempt marker", () => {
  const environment = signInEnvironment({
    agentKey: "codex",
    executable: "codex",
    cwd: "/",
    environment: { HOME: "/home/x", CODEX_HOME: "/accounts/x" },
  }, "marker-value");
  assertEquals(
    Object.keys(environment).filter((name) => name !== "TMPDIR").sort(),
    [
      SIGN_IN_MARKER_VARIABLE,
      "BROWSER",
      "CODEX_HOME",
      "HOME",
      "PATH",
      "SHELL",
      "TERM",
    ].sort(),
  );
  assertEquals(environment.BROWSER, "/bin/false");
});

test("a machine offers remote login only where it can run one", async () => {
  const target = {
    agentKey: "codex" as const,
    executable: "codex",
    cwd: "/",
    environment: { HOME: "/" },
  };
  const support = (help: string, platform: NodeJS.Platform = "linux") =>
    new SignInSupport({ platform, readHelp: () => Promise.resolve(help) });
  assertEquals(await support("--device-auth").of(target), "device");
  assertEquals(await support("--with-api-key").of(target), "none");
  assertEquals(await support("--device-auth", "darwin").of(target), "none");
  assertEquals(
    await new SignInSupport({
      platform: "linux",
      scriptExecutable: "/nonexistent/script",
    }).of({ ...target, agentKey: "claude_code" }),
    "none",
  );
});

test("Claude under script gets the exact code and reads signed in", {
  skip: NO_SCRIPT,
}, async () => {
  const run = await world("claude_code");
  try {
    await run.attempts.pollOnce();
    const ready = await run.report("link_ready");
    assertEquals(ready.link, FAKE_CLAUDE_LINK);
    assert(ready.codeNeeded);
    await run.sendCode(CLAUDE_CODE);
    await run.report("signed_in");
    assertEquals(await run.fake.receivedCode(), CLAUDE_CODE);
    assertFalse(JSON.stringify(run.reports).includes(CLAUDE_CODE));
  } finally {
    await run.end();
  }
});

test("a refused code ends the attempt and keeps the earlier login", {
  skip: NO_SCRIPT,
}, async () => {
  const run = await world("claude_code");
  try {
    await writeFile(run.fake.credential, "earlier-login");
    await run.attempts.pollOnce();
    await run.sendCode("wrong-code");
    const failed = await run.report("failed_with_reason");
    assertEquals(failed.reason, "code_refused");
    assertEquals(await run.fake.credentialText(), "earlier-login");
  } finally {
    await run.end();
  }
});

test("Codex seals its device code to the browser and needs no code back", {
  skip: NOT_LINUX,
}, async () => {
  const run = await world("codex");
  try {
    await run.attempts.pollOnce();
    const ready = await run.report("link_ready");
    assertEquals(ready.codeNeeded, false);
    assertEquals(
      await openSignInCode(
        "to_browser",
        run.binding,
        run.browser.privateKey,
        ready.deviceCodeEnvelope!,
      ),
      DEVICE_CODE,
    );
    await run.fake.approve();
    await run.report("signed_in");
    assertFalse(JSON.stringify(run.reports).includes(DEVICE_CODE));
  } finally {
    await run.end();
  }
});

test("a link on an unlisted host is never reported", {
  skip: NOT_LINUX,
}, async () => {
  const run = await world("codex", { link: "https://example.com/device" });
  try {
    await run.attempts.pollOnce();
    const failed = await run.report("failed_with_reason");
    assertEquals(failed.reason, "link_refused");
    assertFalse(JSON.stringify(run.reports).includes("example.com"));
  } finally {
    await run.end();
  }
});

test("cancel stops the login and a child that left its session", {
  skip: NOT_LINUX,
}, async () => {
  const run = await world("codex", { spawnSessionChild: true });
  try {
    await writeFile(run.fake.credential, "earlier-login");
    await run.attempts.pollOnce();
    await run.report("link_ready");
    const child = await run.fake.sessionChildPid();
    assert(alive(child));
    await run.cancel();
    await until(() => alive(child) ? undefined : true);
    assertEquals(await run.fake.credentialText(), "earlier-login");
    assertEquals(run.reports.length, 1);
  } finally {
    await run.end();
  }
});

test("stopping the worker stops the login and says why", {
  skip: NOT_LINUX,
}, async () => {
  const run = await world("codex", { spawnSessionChild: true });
  try {
    await run.attempts.pollOnce();
    await run.report("link_ready");
    const child = await run.fake.sessionChildPid();
    await run.attempts.stop();
    assertEquals(
      (await run.report("failed_with_reason")).reason,
      "worker_stopped",
    );
    await until(() => alive(child) ? undefined : true);
  } finally {
    await run.end();
  }
});

test("a failed login that removed the earlier credential gets it back", {
  skip: NOT_LINUX,
}, async () => {
  const run = await world("codex", { deleteCredentialAndFail: true });
  try {
    await writeFile(run.fake.credential, "earlier-login");
    await run.attempts.pollOnce();
    assertEquals(
      (await run.report("failed_with_reason")).reason,
      "command_failed",
    );
    assertEquals(await run.fake.credentialText(), "earlier-login");
    assertEquals(
      await readdir(join(run.fake.stateDir, "sign-in-backups")),
      [],
    );
  } finally {
    await run.end();
  }
});

test("a restart restores a credential whose restore was still pending", async () => {
  const fake = await fakeSignInLogin("codex");
  try {
    await writeFile(fake.credential, "earlier-login");
    await backUpCredential(fake.stateDir, "attempt", fake.credential);
    await writeFile(fake.credential, "renewed-login");
    await restorePendingCredentials(fake.stateDir);
    assertEquals(await readFile(fake.credential, "utf8"), "renewed-login");
  } finally {
    await fake.remove();
  }
});
