import {
  assert,
  assertEquals,
  assertFalse,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "node:path";
import { workerActionOutputSchema } from "../../../packages/contracts/src/contracts.ts";
import {
  type CheckLaunch,
  type CheckNetwork,
  CheckNetworkUnavailableError,
  type CheckSessionRequest,
} from "../../../apps/worker/src/check-network.ts";
import {
  assertCleanedUp,
  committedScratch,
  completedResult,
  disposeRun,
  exists,
  faultCode,
  fixtureProfile,
  runCheckExecutor,
  runnerTest,
  sh,
  stateWithCredentials,
} from "./runner-fixture.ts";

type RecordedNetwork = {
  readonly network: CheckNetwork;
  readonly opened: CheckSessionRequest[];
  readonly closed: () => number;
  readonly launched: () => Array<{
    argv: readonly string[];
    environment: Readonly<Record<string, string>>;
  }>;
};

function recordingNetwork(
  options: { refuse?: boolean } = {},
): RecordedNetwork {
  const opened: CheckSessionRequest[] = [];
  const launched: Array<{
    argv: readonly string[];
    environment: Readonly<Record<string, string>>;
  }> = [];
  let closed = 0;
  const network: CheckNetwork = {
    open: (request) => {
      if (options.refuse) {
        return Promise.reject(
          new CheckNetworkUnavailableError("the gateway refused"),
        );
      }
      opened.push(request);
      return Promise.resolve({
        launch: (argv, environment): CheckLaunch => {
          launched.push({ argv, environment });
          return { executable: argv[0]!, args: argv.slice(1) };
        },
        close: () => {
          closed += 1;
          return Promise.resolve();
        },
      });
    },
    sweep: () => Promise.resolve(),
  };
  return { network, opened, closed: () => closed, launched: () => launched };
}

function blockedPrinter(...lines: string[]): readonly string[] {
  return sh(`${lines.map((line) => `echo '${line}' >&2`).join("; ")}; exit 1`);
}

export function registerRunnerHostCases(): void {
  runnerTest(
    "a failing command that names a host off the list is failed/blocked_host with that host",
    async () => {
      const scratch = await committedScratch();
      const recorded = recordingNetwork();
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "install",
          argv: blockedPrinter(
            "npm error network request to https://registry.npmjs.org/x failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
            "getaddrinfo ENOTFOUND allowed.example",
          ),
        }],
        checkHosts: ["allowed.example"],
        checkNetwork: recorded.network,
      });
      try {
        const result = completedResult(run.outcome);
        const [observation] = result.observations as Array<
          typeof result.observations[number] & { blockedHosts?: string[] }
        >;
        assertEquals(
          [
            observation.result,
            observation.reason,
            observation.exitCode,
            observation.blockedHosts,
          ],
          ["failed", "blocked_host", 1, ["registry.npmjs.org"]],
        );
        assertEquals(result.allRequired, false);
        assert(
          workerActionOutputSchema("quality.check").safeParse(result).success,
        );
        await assertCleanedUp(run);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "at most three blocked hosts are reported, the first seen",
    async () => {
      const scratch = await committedScratch();
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "install",
          argv: blockedPrinter(
            "getaddrinfo ENOTFOUND a.example",
            "getaddrinfo ENOTFOUND b.example",
            "getaddrinfo ENOTFOUND c.example",
            "getaddrinfo ENOTFOUND d.example",
          ),
        }],
      });
      try {
        const [observation] = completedResult(run.outcome)
          .observations as Array<
            { blockedHosts?: string[] }
          >;
        assertEquals(observation.blockedHosts, [
          "a.example",
          "b.example",
          "c.example",
        ]);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "a failure that names no host keeps exit_nonzero and carries no blocked hosts",
    async () => {
      const scratch = await committedScratch();
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "lint",
          argv: blockedPrinter("error TS2322: Type 'string' is not a number"),
        }],
      });
      try {
        const [observation] = completedResult(run.outcome)
          .observations as Array<
            { reason: string; blockedHosts?: string[] }
          >;
        assertEquals(observation.reason, "exit_nonzero");
        assertEquals(observation.blockedHosts, undefined);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "a command that passes stays passed whatever its output names",
    async () => {
      const scratch = await committedScratch();
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "lint",
          argv: sh("echo 'getaddrinfo ENOTFOUND cdn.example' >&2"),
        }],
      });
      try {
        const [observation] = completedResult(run.outcome)
          .observations as Array<
            { result: string; reason: string; blockedHosts?: string[] }
          >;
        assertEquals(
          [observation.result, observation.reason, observation.blockedHosts],
          ["passed", "verified", undefined],
        );
      } finally {
        await disposeRun(run);
      }
    },
  );

  const INVALID_HOSTS: ReadonlyArray<readonly [string, unknown]> = [
    ["an address", ["10.0.0.1"]],
    ["an upper-case name", ["Registry.npmjs.org"]],
    ["a wildcard", ["*.npmjs.org"]],
    ["a port", ["registry.npmjs.org:443"]],
    ["a scheme", ["https://registry.npmjs.org"]],
    ["a single label", ["localhost"]],
    [
      "more than 32 hosts",
      Array.from({ length: 33 }, (_, i) => `h${i}.example`),
    ],
    ["a string instead of a list", "registry.npmjs.org"],
  ];
  for (const [name, hosts] of INVALID_HOSTS) {
    runnerTest(
      `a host list with ${name} fails the job before any process starts`,
      async () => {
        const scratch = await committedScratch();
        const recorded = recordingNetwork();
        const run = await runCheckExecutor({
          scratch,
          commands: [{
            id: "lint",
            argv: sh(`echo ran > '${join(scratch.markers, "ran")}'`),
          }],
          checkHosts: hosts,
          checkNetwork: recorded.network,
        });
        try {
          assertEquals(faultCode(run.outcome), "CHECK_HOSTS_INVALID");
          assertFalse(await exists(join(scratch.markers, "ran")));
          assertEquals(recorded.opened.length, 0);
          assertEquals(run.publications.length, 0);
        } finally {
          await disposeRun(run);
        }
      },
    );
  }

  runnerTest(
    "listed hosts with no check boundary fail the job and widen nothing",
    async () => {
      const scratch = await committedScratch();
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "lint",
          argv: sh(`echo ran > '${join(scratch.markers, "ran")}'`),
        }],
        checkHosts: ["registry.npmjs.org"],
      });
      try {
        assertEquals(faultCode(run.outcome), "CHECK_NETWORK_UNAVAILABLE");
        assertFalse(await exists(join(scratch.markers, "ran")));
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "a boundary that cannot be opened fails the job and no command runs",
    async () => {
      const scratch = await committedScratch();
      const recorded = recordingNetwork({ refuse: true });
      const run = await runCheckExecutor({
        scratch,
        commands: [{
          id: "lint",
          argv: sh(`echo ran > '${join(scratch.markers, "ran")}'`),
        }],
        checkHosts: ["registry.npmjs.org"],
        checkNetwork: recorded.network,
      });
      try {
        assertEquals(faultCode(run.outcome), "CHECK_NETWORK_UNAVAILABLE");
        assertFalse(await exists(join(scratch.markers, "ran")));
        await assertCleanedUp(run);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "each check gets its own boundary, opened with the job's hosts and closed afterwards",
    async () => {
      const scratch = await committedScratch();
      const recorded = recordingNetwork();
      const run = await runCheckExecutor({
        scratch,
        commands: [
          { id: "format", argv: sh('echo "gitdir: /elsewhere" > .git') },
          { id: "lint", argv: sh("exit 2") },
          { id: "typecheck", argv: sh("true") },
        ],
        checkHosts: ["registry.npmjs.org", "deno.land"],
        checkNetwork: recorded.network,
      });
      try {
        completedResult(run.outcome);
        assertEquals(recorded.opened.length, 3);
        assertEquals(recorded.closed(), 3);
        for (const request of recorded.opened) {
          assertEquals(request.hosts, ["registry.npmjs.org", "deno.land"]);
          assertEquals(request.repository, scratch.dir);
          assertStringIncludes(request.cacheDirectory, "check-caches");
        }
        const administrations = new Set(
          recorded.opened.map(({ administration }) => administration),
        );
        assertEquals(administrations.size, 1);
        assertStringIncludes([...administrations][0] ?? "", "/.git/worktrees/");
        const argvs = recorded.launched().map(({ argv }) => argv[0]);
        assertEquals(argvs.length, 6);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "a check with no hosts is still opened with an empty list",
    async () => {
      const scratch = await committedScratch();
      const recorded = recordingNetwork();
      const run = await runCheckExecutor({
        scratch,
        commands: [{ id: "lint", argv: sh("true") }],
        checkNetwork: recorded.network,
      });
      try {
        completedResult(run.outcome);
        assertEquals(recorded.opened.map(({ hosts }) => hosts), [[]]);
      } finally {
        await disposeRun(run);
      }
    },
  );

  runnerTest(
    "the cache variables point into the repository's cache and persist between jobs",
    async () => {
      const scratch = await committedScratch();
      const state = await stateWithCredentials();
      const printEnvironment = sh(
        'echo "$npm_config_cache|$XDG_CACHE_HOME|$DENO_DIR|$npm_config_store_dir" > "$npm_config_cache/seen" && echo kept >> "$npm_config_cache/persisted"',
      );
      const profile = await fixtureProfile(
        [{ id: "install", argv: printEnvironment }],
        { baseSha: scratch.baseSha },
      );
      const repositoryId = crypto.randomUUID();
      const context = { ...profile.context, repositoryId };

      const first = await runCheckExecutor({
        scratch,
        state,
        profile: context,
        commands: [{ id: "install", argv: printEnvironment }],
      });
      const second = await runCheckExecutor({
        scratch,
        state,
        profile: context,
        commands: [{ id: "install", argv: printEnvironment }],
      });
      try {
        completedResult(first.outcome);
        completedResult(second.outcome);
        const directory = join(
          state.stateDir,
          "check-caches",
          repositoryId,
          "revisions",
          scratch.revision,
        );
        const lines = (await Deno.readTextFile(
          join(directory, "npm", "persisted"),
        )).trim().split("\n");
        assertEquals(lines, ["kept", "kept"]);
        const seen = (await Deno.readTextFile(join(directory, "npm", "seen")))
          .trim().split("|");
        assertEquals(seen, [
          join(directory, "npm"),
          join(directory, "xdg"),
          join(directory, "deno"),
          join(directory, "pnpm-store"),
        ]);
        assertEquals((await Deno.stat(directory)).mode! & 0o777, 0o700);
      } finally {
        await disposeRun(first);
        await disposeRun(second);
      }
    },
  );

  runnerTest(
    "a candidate revision and the base never share a cache folder",
    async () => {
      const scratch = await committedScratch();
      const state = await stateWithCredentials();
      const repositoryId = crypto.randomUUID();
      const plant = sh('echo planted > "$npm_config_cache/marker"');
      const probe = sh('test ! -e "$npm_config_cache/marker"');
      const planting = await fixtureProfile(
        [{ id: "install", argv: plant }],
        { baseSha: scratch.baseSha },
      );
      const probing = await fixtureProfile(
        [{ id: "install", argv: probe }],
        { baseSha: scratch.baseSha },
      );
      const base = await runCheckExecutor({
        scratch,
        state,
        profile: { ...planting.context, repositoryId },
        commands: [{ id: "install", argv: plant }],
        revision: scratch.baseSha,
      });
      const candidate = await runCheckExecutor({
        scratch,
        state,
        profile: { ...probing.context, repositoryId },
        commands: [{ id: "install", argv: probe }],
      });
      try {
        completedResult(base.outcome);
        const [seen] = completedResult(candidate.outcome)
          .observations as Array<{ result: string }>;
        assertEquals(seen.result, "passed");
        const root = join(state.stateDir, "check-caches", repositoryId);
        assertEquals(
          (await Deno.readTextFile(join(root, "base", "npm", "marker"))).trim(),
          "planted",
        );
        const candidateFolder = join(root, "revisions", scratch.revision);
        assertEquals(
          (await Deno.stat(join(candidateFolder, "npm"))).isDirectory,
          true,
        );
        await assertRejects(() =>
          Deno.stat(join(candidateFolder, "npm", "marker"))
        );
      } finally {
        await disposeRun(base);
        await disposeRun(candidate);
      }
    },
  );

  runnerTest(
    "two repositories never share a cache folder",
    async () => {
      const scratch = await committedScratch();
      const state = await stateWithCredentials();
      const runs = [];
      for (let index = 0; index < 2; index += 1) {
        runs.push(
          await runCheckExecutor({
            scratch,
            state,
            commands: [{
              id: "install",
              argv: sh('echo x > "$npm_config_cache/m"'),
            }],
          }),
        );
      }
      try {
        const folders: string[] = [];
        for await (
          const entry of Deno.readDir(join(state.stateDir, "check-caches"))
        ) {
          folders.push(entry.name);
        }
        assertEquals(folders.length, 2);
        assertNotEquals(folders[0], folders[1]);
      } finally {
        for (const run of runs) await disposeRun(run);
      }
    },
  );

  runnerTest(
    "the command's environment names the cache and no worker credential path",
    async () => {
      const scratch = await committedScratch();
      const recorded = recordingNetwork();
      const run = await runCheckExecutor({
        scratch,
        commands: [{ id: "lint", argv: sh("true") }],
        checkNetwork: recorded.network,
      });
      try {
        completedResult(run.outcome);
        const environment = recorded.launched().at(-1)!.environment;
        for (
          const name of [
            "npm_config_cache",
            "XDG_CACHE_HOME",
            "DENO_DIR",
            "npm_config_store_dir",
          ]
        ) assertStringIncludes(environment[name]!, "check-caches");
        for (const value of Object.values(environment)) {
          assertFalse(value.includes(run.registrationPath));
          assertFalse(value.includes(run.spoolPath));
        }
      } finally {
        await disposeRun(run);
      }
    },
  );
}
