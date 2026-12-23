import { test } from "node:test";
import {
  chmod,
  mkdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  FAKE_CLAUDE_VERSION_PRELUDE,
  SYNTHETIC_CLAUDE_CREDENTIALS,
} from "../helpers/harness-auth.ts";
import { localAssignment } from "../helpers/worker-execution/recovery-support.ts";
import {
  claudeFreeformPermissions,
  createClaudeHarnessExecutor,
} from "../../apps/worker/src/claude-harness.ts";
import type { WorkerArtifactPublishRequest } from "../../apps/worker/src/client.ts";
import { sha256Hex } from "../../apps/worker/src/harness-common.ts";
import type { BrowserRunner } from "../../apps/worker/src/mock-render.ts";
import type { ToolGatewaySession } from "../../apps/worker/src/tool-gateway.ts";
import type { JobAssignment } from "../../apps/worker/src/types.ts";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const INIT =
  `printf '%s\\n' '{"type":"system","subtype":"init","session_id":"${SESSION_ID}","claude_code_version":"2.1.0","model":"m","capabilities":[]}'`;
const RESULT =
  `printf '%s\\n' '{"type":"result","subtype":"success","is_error":false,"session_id":"${SESSION_ID}","result":"The design is in out/.","total_cost_usd":0.25}'`;

type Published = Omit<
  WorkerArtifactPublishRequest,
  | "leaseToken"
  | "fence"
  | "workerSessionId"
  | "workerSessionGeneration"
  | "signal"
>;

function browser(available: boolean): BrowserRunner {
  return {
    available: () => Promise.resolve(available),
    render: () => Promise.resolve(new Uint8Array([137, 80, 78, 71])),
  };
}

function designGatewayWithoutSocket(): Promise<ToolGatewaySession> {
  const url = "http://127.0.0.1:9/mcp";
  const token = "design-gateway-token";
  return Promise.resolve({
    url,
    token,
    tools: [],
    builtinTools: [],
    mcpConfig: () => ({}),
    close: () => Promise.resolve(),
  });
}

async function designRun(
  body: string,
  allowedTools: readonly string[],
  browserRunner: BrowserRunner = browser(true),
) {
  const dir = await makeTempDir({ prefix: "bakery-claude-design-" });
  const authSource = `${dir}/auth-source`;
  await mkdir(authSource, { recursive: true, mode: 0o700 });
  await writeFile(
    `${authSource}/.credentials.json`,
    SYNTHETIC_CLAUDE_CREDENTIALS,
  );
  const argsPath = `${dir}/args.txt`;
  const promptPath = `${dir}/prompt.txt`;
  const fake = `${dir}/fake-claude`;
  await writeFile(
    fake,
    `#!/bin/sh\n${FAKE_CLAUDE_VERSION_PRELUDE}\ncat > '${promptPath}'\nprintf '%s\\n' "$@" > '${argsPath}'\n${body}\n`,
  );
  await chmod(fake, 0o755);
  const published: Published[] = [];
  const gatewaySecrets: (readonly string[])[] = [];
  const assignment = {
    ...localAssignment(),
    action: "agent.freeform",
    agentSessionId: crypto.randomUUID(),
    input: {
      prompt: "Design the settings page.",
      maxTurns: 3,
      timeout: "30s",
      maxCostUsd: 1,
      allowedTools: [...allowedTools],
    },
  } as JobAssignment;
  const outcome = await createClaudeHarnessExecutor({
    publishFor: () => async (request) => {
      published.push(request);
      return {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: await sha256Hex(request.bytes),
      };
    },
    repositoryFor: () => dir,
    claudeExecutable: fake,
    stateDir: `${dir}/worker-state`,
    authSourceDir: authSource,
    timeLimitMs: 30_000,
    browserRunner,
    designToolGateway: (_outDir, _browser, _signal, secrets) => {
      gatewaySecrets.push(secrets ?? []);
      return designGatewayWithoutSocket();
    },
  }).execute(assignment, new AbortController().signal);
  const read = (path: string) => readFile(path, "utf8").catch(() => "");
  const root = `${dir}/worker-state/claude-harness/${assignment.attemptId}`;
  return {
    outcome,
    published,
    assignment,
    gatewaySecrets,
    args: await read(argsPath),
    prompt: await read(promptPath),
    outDir: `${root}/work/out`,
    config: `${root}/config`,
  };
}

type ClaudeRules = Readonly<{
  allowed: readonly string[];
  denied: readonly string[];
}>;

function claudeRuleMatches(rule: string, tool: string, path: string): boolean {
  if (rule === tool) return true;
  const tree = /^([A-Za-z]+)\(\/\/([^/].*)\/\*\*\)$/.exec(rule);
  if (tree === null || tree[1] !== tool) return false;
  return path.startsWith(`/${tree[2]}/`);
}

function dontAskPermits(
  rules: ClaudeRules,
  tool: string,
  path: string,
): boolean {
  if (rules.denied.some((rule) => claudeRuleMatches(rule, tool, path))) {
    return false;
  }
  return rules.allowed.some((rule) => claudeRuleMatches(rule, tool, path));
}

function rulesFromArgs(args: readonly string[]): ClaudeRules {
  const denialsStart = args.indexOf("--disallowedTools") + 1;
  const denialsEnd = args.findIndex((arg, index) =>
    index >= denialsStart && arg.startsWith("--")
  );
  return {
    allowed: args[args.indexOf("--allowedTools") + 1]!.split(","),
    denied: args.slice(denialsStart, denialsEnd),
  };
}

const WRITES_FILES = [
  "mkdir -p out/screens",
  "printf '<!doctype html><title>Settings</title>' > out/settings.html",
  "printf 'png' > out/screens/settings-1440x900-light.png",
  "printf '# Settings spec' > out/spec.md",
  "printf 'not published' > notes.txt",
].join("\n");

test("a Claude step that may write files publishes what it wrote in out/ beside its answer", async () => {
  const run = await designRun(
    [INIT, WRITES_FILES, RESULT].join("\n"),
    ["Read", "Write", "Edit"],
  );
  assertEquals(run.outcome.status, "completed");
  if (run.outcome.status !== "completed") throw new Error("unreachable");
  const result = run.outcome.result as { artifacts: unknown[] };
  assertEquals(result.artifacts.length, 4);
  assertEquals(
    new TextDecoder().decode(run.published[0]!.bytes),
    "The design is in out/.",
  );
  assertEquals(
    run.published.slice(1).map((request) => [
      request.name.split("/").slice(1).join("/"),
      request.artifactType,
      request.mediaType,
    ]),
    [
      ["screens/settings-1440x900-light.png", "image", "image/png"],
      ["settings.html", "design", "text/html"],
      ["spec.md", "design", "text/markdown"],
    ],
  );
  assert(run.prompt.includes(run.outDir), "the session is told where out/ is");
});

test("a Claude step may write only inside out/: the repository, skills and config are denied", async () => {
  const run = await designRun([INIT, RESULT].join("\n"), ["Read", "Write"]);
  assertEquals(run.outcome.status, "completed");
  const args = run.args.split("\n");
  const allowed = args[args.indexOf("--allowedTools") + 1]!.split(",");
  assertEquals(allowed, ["Read", `Write(/${resolve(run.outDir)}/**)`]);
  assertFalse(allowed.includes("Write"), "Write is never allowed everywhere");
  assertEquals(args[args.indexOf("--tools") + 1], "Read,Write");
  assert(args.includes(`Write(/${resolve(run.config)}/**)`));
  assert(args.includes(`Edit(/${resolve(run.config)}/**)`));
});

test("the write rules allow out/ alone and deny every protected folder", () => {
  const permissions = claudeFreeformPermissions({
    tools: ["Read", "Glob", "Write", "Edit", "RenderMock"],
    outDir: "/attempt/work/out",
    protectedDirectories: ["/repository", "/skills/one", "/attempt/config"],
  });
  assertEquals(permissions.tools, ["Read", "Glob", "Write", "Edit"]);
  assertEquals(permissions.allowed, [
    "Read",
    "Glob",
    "Write(//attempt/work/out/**)",
    "Edit(//attempt/work/out/**)",
  ]);
  assertEquals(permissions.denied, [
    "Write(//repository/**)",
    "Edit(//repository/**)",
    "Write(//skills/one/**)",
    "Edit(//skills/one/**)",
    "Write(//attempt/config/**)",
    "Edit(//attempt/config/**)",
  ]);
});

test("a read-only step gets no write rules at all", () => {
  const permissions = claudeFreeformPermissions({
    tools: ["Read", "Glob", "Grep"],
    outDir: undefined,
    protectedDirectories: ["/repository"],
  });
  assertEquals(permissions, {
    tools: ["Read", "Glob", "Grep"],
    allowed: ["Read", "Glob", "Grep"],
    denied: [],
  });
});

test("a web step keeps its web tools allowed beside the write rules", () => {
  const permissions = claudeFreeformPermissions({
    tools: ["Read", "WebSearch", "WebFetch", "Write"],
    outDir: "/attempt/work/out",
    protectedDirectories: [],
  });
  assertEquals(permissions.tools, ["Read", "WebSearch", "WebFetch", "Write"]);
  assertEquals(permissions.allowed, [
    "Read",
    "WebSearch",
    "WebFetch",
    "Write(//attempt/work/out/**)",
  ]);
});

test("write rules use Claude's absolute path form: two slashes, then the path from the filesystem root", () => {
  const permissions = claudeFreeformPermissions({
    tools: ["Write"],
    outDir: "/attempt/work/../work/out/",
    protectedDirectories: ["/repository/"],
  });
  assertEquals(permissions.allowed, ["Write(//attempt/work/out/**)"]);
  assertEquals(permissions.denied[0], "Write(//repository/**)");
  for (const rule of [...permissions.allowed, ...permissions.denied]) {
    assertFalse(rule.includes("///"), `${rule} has no empty path segment`);
  }
});

test("write rules name the real path when the attempt root is reached through a symlink", async () => {
  const real = await realpath(
    await makeTempDir({ prefix: "claude-write-rules-real-" }),
  );
  const linkParent = await makeTempDir({ prefix: "claude-write-rules-link-" });
  const linked = `${linkParent}/attempt`;
  await mkdir(`${real}/config`);
  await symlink(real, linked);
  const permissions = claudeFreeformPermissions({
    tools: ["Write"],
    outDir: `${linked}/out`,
    protectedDirectories: [`${linked}/config`],
  });
  assertEquals(permissions.allowed, [`Write(/${real}/out/**)`]);
  assertEquals(permissions.denied[0], `Write(/${real}/config/**)`);
});

test("under dontAsk a write is permitted inside out/ alone, never in the workspace or the user's home", () => {
  const rules = claudeFreeformPermissions({
    tools: ["Read", "Write", "Edit"],
    outDir: "/attempt/out",
    protectedDirectories: ["/attempt/config", "/home/user/repository"],
  });
  assert(dontAskPermits(rules, "Write", "/attempt/out/settings.html"));
  assert(dontAskPermits(rules, "Edit", "/attempt/out/screens/a.png"));
  assert(dontAskPermits(rules, "Read", "/home/user/repository/README.md"));
  for (const tool of ["Write", "Edit"]) {
    for (
      const path of [
        "/home/user/.bashrc",
        "/home/user/repository/src/main.ts",
        "/attempt/config/settings.json",
        "/attempt/outside.txt",
        "/attempt/out",
        "/etc/passwd",
      ]
    ) {
      assertFalse(dontAskPermits(rules, tool, path), `${tool} ${path}`);
    }
  }
});

test("the Claude session runs under dontAsk and its rules refuse a write outside out/", async () => {
  const run = await designRun([INIT, RESULT].join("\n"), ["Read", "Write"]);
  assertEquals(run.outcome.status, "completed");
  const args = run.args.split("\n");
  assertEquals(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  const rules = rulesFromArgs(args);
  const outDir = resolve(run.outDir);
  const config = resolve(run.config);
  assert(dontAskPermits(rules, "Write", `${outDir}/settings.html`));
  assertFalse(dontAskPermits(rules, "Write", "/home/user/.bashrc"));
  assertFalse(dontAskPermits(rules, "Write", `${config}/settings.json`));
  assertFalse(
    dontAskPermits(rules, "Write", `${resolve(outDir, "..")}/notes.txt`),
  );
});

test("a Claude step that renders mocks gets the render tool through its own MCP server", async () => {
  const run = await designRun(
    [INIT, RESULT].join("\n"),
    ["Read", "Write", "RenderMock"],
  );
  assertEquals(run.outcome.status, "completed");
  const args = run.args.split("\n");
  const allowed = args[args.indexOf("--allowedTools") + 1]!.split(",");
  assert(allowed.includes("mcp__bakery_design__render_html_to_png"));
  assertFalse(args[args.indexOf("--tools") + 1]!.includes("RenderMock"));
  assert(args.includes("--mcp-config"));
  assert(run.prompt.includes("mcp__bakery_design__render_html_to_png"));
  assert(
    run.prompt.includes("<stem>-<width>x<height>-<scheme>.png"),
    "the session is told the tool names the PNG",
  );
});

test("the render tool is opened with the run's secrets, so a mock is redacted before it is rendered", async () => {
  const run = await designRun(
    [INIT, RESULT].join("\n"),
    ["Read", "Write", "RenderMock"],
  );
  assertEquals(run.outcome.status, "completed");
  assertEquals(run.gatewaySecrets.length, 1);
  assert(
    run.gatewaySecrets[0]!.includes(run.assignment.leaseToken),
    "the lease token is redacted from every mock the tool renders",
  );
});

test("a Claude step that renders mocks on a machine with no browser fails at once, before any session starts", async () => {
  const run = await designRun(
    [INIT, RESULT].join("\n"),
    ["Read", "Write", "RenderMock"],
    browser(false),
  );
  assertEquals(run.outcome.status, "failed");
  if (run.outcome.status !== "failed") throw new Error("unreachable");
  const fault = run.outcome.fault as { code: string; retryable: boolean };
  assertEquals(fault.code, "CLAUDE_HARNESS_BROWSER_UNAVAILABLE");
  assertEquals(fault.retryable, false);
  assertEquals(run.args, "");
  assertEquals(run.published, []);
  assertEquals(run.gatewaySecrets, []);
});

test("a read-only Claude step writes nothing and is told nothing about out/", async () => {
  const run = await designRun([INIT, RESULT].join("\n"), ["Read", "Glob"]);
  assertEquals(run.outcome.status, "completed");
  if (run.outcome.status !== "completed") throw new Error("unreachable");
  const result = run.outcome.result as { artifacts: unknown[] };
  assertEquals(result.artifacts.length, 1);
  const args = run.args.split("\n");
  assertEquals(args[args.indexOf("--allowedTools") + 1], "Read,Glob");
  assertFalse(run.prompt.includes("out/ folder"));
});
