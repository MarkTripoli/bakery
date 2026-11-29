import { assert, assertEquals, assertFalse, assertThrows } from "@std/assert";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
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

const CLAUDE_A = "0b1c2d3e-0000-4000-8000-00000000000a";
const CLAUDE_B = "0b1c2d3e-0000-4000-8000-00000000000b";
const CODEX_A = "0b1c2d3e-0000-4000-8000-00000000000c";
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

Deno.test("each placement gets its own private folder under accounts/<agent>/<placement>", async () => {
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

Deno.test("sign out logs the agent out inside the placement folder, then removes only that folder", async () => {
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

Deno.test("a folder whose placement is gone is logged out and removed; other names are left alone", async () => {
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

Deno.test("folder names outside the account root or not placement ids are refused", () => {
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

Deno.test("sync reads placements from the server and reports a change once", async () => {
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

Deno.test("sign-in is read per placement folder: one signed-in placement makes the agent signed in", async () => {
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
