import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { CHECK_REASON_RESULTS } from "../../packages/contracts/src/check-evidence.ts";
import { RepositoryInspectionCheckResultSchema } from "../../packages/contracts/src/repository-inspection.ts";
import { CheckReportSchema } from "../../apps/server/src/modules/delivery/check-report.ts";
import {
  assembleCheckHosts,
  type CheckHostState,
  detectCheckHostDefaults,
  effectiveCheckHosts,
  normalizeCheckHost,
  planCheckHostWrite,
  sourcePackageFiles,
  validateCheckHosts,
} from "../../apps/server/src/modules/projects/check-host-rules.ts";

const accepted: ReadonlyArray<[string, string]> = [
  ["registry.npmjs.org", "registry.npmjs.org"],
  ["JSR.io", "jsr.io"],
  ["  npm.jsr.io ", "npm.jsr.io"],
  ["xn--bcher-kva.example", "xn--bcher-kva.example"],
  ["a-b.example.com", "a-b.example.com"],
  [`${"a".repeat(63)}.example`, `${"a".repeat(63)}.example`],
  ["1password.com", "1password.com"],
];

const rejected: ReadonlyArray<[string, string]> = [
  ["", "empty"],
  ["   ", "blank"],
  ["*.npmjs.org", "wildcard"],
  ["127.0.0.1", "IPv4 address"],
  ["10.0.0.300", "numeric last label"],
  ["::1", "IPv6 address"],
  ["[2001:db8::1]", "bracketed IPv6 address"],
  ["registry.npmjs.org:443", "port"],
  ["https://registry.npmjs.org", "scheme"],
  ["registry.npmjs.org/path", "path"],
  ["registry.npmjs.org.", "trailing dot"],
  ["my_registry.example", "underscore"],
  ["localhost", "localhost"],
  ["api.localhost", "localhost subdomain"],
  ["intranet", "single label"],
  [`${"a".repeat(64)}.example`, "label longer than 63"],
  [
    `${Array.from({ length: 64 }, () => "abc").join(".")}.example`,
    "longer than 253",
  ],
  ["-bad.example", "leading hyphen"],
  ["bad-.example", "trailing hyphen"],
  ["bad..example", "empty label"],
  ["exa mple.com", "space"],
];

test("a host name is accepted only as an exact lowercase DNS name", () => {
  for (const [raw, host] of accepted) {
    assertEquals(normalizeCheckHost(raw), host, raw);
  }
  for (const [raw, why] of rejected) {
    assertEquals(normalizeCheckHost(raw), null, why);
  }
});

test("a list names the first entry that is invalid, repeated or past the limit", () => {
  assertEquals(validateCheckHosts(["jsr.io", "Registry.npmjs.org"]), {
    ok: true,
    hosts: ["jsr.io", "registry.npmjs.org"],
  });
  assertEquals(validateCheckHosts(["jsr.io", "https://jsr.io"]), {
    ok: false,
    reason: "check_host_invalid",
    index: 1,
  });
  assertEquals(validateCheckHosts(["jsr.io", "JSR.IO"]), {
    ok: false,
    reason: "check_host_duplicate",
    index: 1,
  });
  assertEquals(
    validateCheckHosts(
      Array.from({ length: 33 }, (_, index) => `h${index}.example`),
    ),
    { ok: false, reason: "check_hosts_too_many", index: 32 },
  );
  assertEquals(validateCheckHosts([]), { ok: true, hosts: [] });
});

test("the registries a repository declares become defaults with their file", () => {
  const defaults = detectCheckHostDefaults([
    {
      path: "package.json",
      text: JSON.stringify({
        devDependencies: { typescript: "5.0.0" },
        dependencies: { "@std/path": "npm:@jsr/std__path@1" },
      }),
    },
    {
      path: "apps/server/deno.jsonc",
      text: `{
        // imports
        "imports": { "@std/assert": "jsr:@std/assert@1", "zod": "npm:zod@4", },
      }`,
    },
    {
      path: ".npmrc",
      text:
        "@jsr:registry=https://npm.jsr.io\nregistry=https://npm.example.com/\n",
    },
    { path: "packages/lib/jsr.json", text: '{ "name": "@x/lib" }' },
    { path: "src/main.ts", text: "fetch('https://evil.example')" },
  ]);
  assertEquals(defaults, {
    readable: true,
    hosts: [
      { host: "jsr.io", foundIn: "apps/server/deno.jsonc" },
      { host: "npm.example.com", foundIn: ".npmrc" },
      { host: "npm.jsr.io", foundIn: ".npmrc" },
      { host: "registry.npmjs.org", foundIn: "apps/server/deno.jsonc" },
    ],
  });
});

test("a yarn or pnpm registry setting names its host", () => {
  assertEquals(
    detectCheckHostDefaults([
      {
        path: ".yarnrc.yml",
        text: 'npmRegistryServer: "https://yarn.example.org"\n',
      },
      {
        path: "pnpm-workspace.yaml",
        text: "registry: https://pnpm.example.org\npackages:\n  - apps/*\n",
      },
    ]).hosts,
    [
      { host: "pnpm.example.org", foundIn: "pnpm-workspace.yaml" },
      { host: "yarn.example.org", foundIn: ".yarnrc.yml" },
    ],
  );
});

test("a package file that cannot be read leaves the defaults unreadable", () => {
  assertEquals(
    detectCheckHostDefaults([
      { path: "package.json", text: null },
      { path: "deno.json", text: '{ "imports": { "a": "jsr:@a/b" } }' },
    ]),
    { readable: false, hosts: [{ host: "jsr.io", foundIn: "deno.json" }] },
  );
  assertEquals(
    detectCheckHostDefaults([{ path: "package.json", text: "{ not json" }])
      .readable,
    false,
  );
  assertEquals(detectCheckHostDefaults([]), { readable: true, hosts: [] });
});

test("package files come from the source entries, skipped files and registry reads", () => {
  assertEquals(
    sourcePackageFiles(
      {
        entries: [
          { path: "package.json", contentBase64: btoa("{}") },
          { path: "src/a.js", contentBase64: btoa("x") },
        ],
        skipped: [{ path: "apps/web/package.json" }, { path: "big.bin" }],
      },
      [{ path: ".npmrc", text: "registry=https://r.example.com" }],
    ),
    [
      { path: "package.json", text: "{}" },
      { path: "apps/web/package.json", text: null },
      { path: ".npmrc", text: "registry=https://r.example.com" },
    ],
  );
});

const defaults = [
  { host: "jsr.io", foundIn: "deno.json" },
  { host: "registry.npmjs.org", foundIn: "package.json" },
];

test("before any save the defaults alone are the list", () => {
  const state: CheckHostState = {
    defaults,
    defaultsReadable: true,
    saved: false,
    rows: [],
  };
  assertEquals(assembleCheckHosts(state), {
    hosts: [
      {
        host: "jsr.io",
        source: "default",
        foundIn: "deno.json",
        addedByName: null,
        addedAt: null,
      },
      {
        host: "registry.npmjs.org",
        source: "default",
        foundIn: "package.json",
        addedByName: null,
        addedAt: null,
      },
    ],
    removedDefaults: [],
    defaultsReadable: true,
  });
  assertEquals(
    assembleCheckHosts({
      defaults: [],
      defaultsReadable: false,
      saved: false,
      rows: [],
    }),
    { hosts: [], removedDefaults: [], defaultsReadable: false },
  );
});

test("a saved list lists defaults first, then added hosts, and remembers removed defaults", () => {
  const state: CheckHostState = {
    defaults: [...defaults, { host: "npm.jsr.io", foundIn: ".npmrc" }],
    defaultsReadable: true,
    saved: true,
    rows: [
      {
        host: "registry.npmjs.org",
        source: "default",
        foundIn: "package.json",
        removed: false,
        addedByName: null,
        addedAt: null,
      },
      {
        host: "jsr.io",
        source: "default",
        foundIn: "deno.json",
        removed: true,
        addedByName: null,
        addedAt: null,
      },
      {
        host: "cdn.example.com",
        source: "added",
        foundIn: null,
        removed: false,
        addedByName: "Ada",
        addedAt: "2026-12-09T10:00:00.000000Z",
      },
      {
        host: "api.example.com",
        source: "added",
        foundIn: null,
        removed: false,
        addedByName: "Ada",
        addedAt: "2026-12-09T10:00:00.000000Z",
      },
    ],
  };
  const model = assembleCheckHosts(state);
  assertEquals(model.hosts.map(({ host, source }) => [host, source]), [
    ["npm.jsr.io", "default"],
    ["registry.npmjs.org", "default"],
    ["api.example.com", "added"],
    ["cdn.example.com", "added"],
  ]);
  assertEquals(model.removedDefaults, ["jsr.io"]);
  assertEquals(effectiveCheckHosts(state), [
    "api.example.com",
    "cdn.example.com",
    "npm.jsr.io",
    "registry.npmjs.org",
  ]);
});

test("a save keeps who added a host, remembers a removed default and restores one added back", () => {
  const base: CheckHostState = {
    defaults,
    defaultsReadable: true,
    saved: false,
    rows: [],
  };
  assertEquals(
    planCheckHostWrite(base, ["registry.npmjs.org", "cdn.example.com"]),
    [
      {
        host: "cdn.example.com",
        source: "added",
        foundIn: null,
        removed: false,
        keepAddedBy: false,
      },
      {
        host: "jsr.io",
        source: "default",
        foundIn: "deno.json",
        removed: true,
        keepAddedBy: false,
      },
      {
        host: "registry.npmjs.org",
        source: "default",
        foundIn: "package.json",
        removed: false,
        keepAddedBy: false,
      },
    ],
  );
  const saved: CheckHostState = {
    ...base,
    saved: true,
    rows: [
      {
        host: "cdn.example.com",
        source: "added",
        foundIn: null,
        removed: false,
        addedByName: "Ada",
        addedAt: "2026-12-09T10:00:00.000000Z",
      },
      {
        host: "jsr.io",
        source: "default",
        foundIn: "deno.json",
        removed: true,
        addedByName: null,
        addedAt: null,
      },
    ],
  };
  assertEquals(
    planCheckHostWrite(saved, ["jsr.io", "cdn.example.com"]).map((
      write,
    ) => [write.host, write.source, write.removed, write.keepAddedBy]),
    [
      ["cdn.example.com", "added", false, true],
      ["jsr.io", "default", false, false],
      ["registry.npmjs.org", "default", true, false],
    ],
  );
});

test("a check that needed a blocked host fails and names the hosts", () => {
  assertEquals(CHECK_REASON_RESULTS.blocked_host, "failed");
  const readiness = {
    id: "deno.check.root",
    template: "deno.check.v1",
    required: true,
    status: "failed",
    reason: "blocked_host",
    exitCode: 1,
    outputDigest: "a".repeat(64),
    durationMs: 10,
  };
  assertEquals(
    RepositoryInspectionCheckResultSchema.safeParse({
      ...readiness,
      blockedHosts: ["jsr.io"],
    }).success,
    true,
  );
  assertEquals(
    RepositoryInspectionCheckResultSchema.safeParse({
      ...readiness,
      blockedHosts: [],
    }).success,
    false,
  );
  const observation = {
    checkRunId: crypto.randomUUID(),
    checkId: "lint",
    kind: "command",
    ruleKey: null,
    result: "failed",
    reason: "blocked_host",
    exitCode: 1,
    durationMs: 5,
    outputDigest: null,
    evidence: null,
  };
  const report = (blockedHosts: string[]) => ({
    allRequired: false,
    checkRunIds: [observation.checkRunId],
    failedCheckIds: [observation.checkRunId],
    observations: [{ ...observation, blockedHosts }],
    headSha: "b".repeat(40),
    baseSha: "c".repeat(40),
    policyDigest: "d".repeat(64),
  });
  assertEquals(CheckReportSchema.safeParse(report(["jsr.io"])).success, true);
  assertEquals(
    CheckReportSchema.safeParse(
      report(["a.example", "b.example", "c.example", "d.example"]),
    )
      .success,
    false,
  );
  assertEquals(
    CheckReportSchema.safeParse(report([`${"x".repeat(80)}.io`])).success,
    false,
  );
});
