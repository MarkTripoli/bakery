import { assert, assertEquals, assertRejects } from "@std/assert";
import { EventEmitter } from "node:events";
import { Buffer } from "node:buffer";
import type { request as httpsRequest } from "node:https";
import {
  createPinnedHttpSourceFetch,
  createSkillSourceAdapterForTest,
  createSkillSourceLocatorNormalizer,
  type GitCommandInvocation,
  type HttpSourceFetch,
  SkillSourceAdapterError,
  type SkillSourceType,
} from "../../apps/server/src/modules/catalog/source-adapters.ts";
import { endpointTemplateProblem } from "../../apps/server/src/modules/mcp/server-commands.ts";
import {
  EGRESS_REFUSED,
  guardedLookup,
} from "../../apps/server/src/modules/execution/provider-egress.ts";
import {
  ADDRESS_REFUSED,
  createGuardedLookup,
  createPublicHttpsPolicy,
} from "../../apps/server/src/platform/telemetry-destinations/address-policy.ts";
import { gitLauncherArgs } from "../../apps/server/src/platform/server-exec.ts";
import {
  createPinnedFetch,
  isIncompleteBody,
} from "../../apps/server/src/platform/telemetry-destinations/pinned-fetch.ts";
import { readFile } from "node:fs/promises";

const answers: Record<string, readonly string[]> = {
  "skills.example.com": ["93.184.216.34"],
  "inside.example.com": ["10.0.0.7"],
  "mixed.example.com": ["93.184.216.34", "169.254.169.254"],
};

const resolveHost = (host: string): Promise<readonly string[]> =>
  answers[host] ? Promise.resolve(answers[host]) : Promise.reject(new Error());

const refusedLocators = [
  "https://10.0.0.7/skills.git",
  "https://[::ffff:127.0.0.1]/skills.git",
  "https://inside.example.com/skills.git",
  "https://mixed.example.com/skills.git",
];

function recordingAdapter() {
  const calls: string[] = [];
  const httpFetch: HttpSourceFetch = (url) => {
    calls.push(url);
    return Promise.resolve({
      status: 302,
      url,
      headers: new Headers({ location: "https://10.0.0.7/archive.tar.gz" }),
      body: null,
    });
  };
  const gitRunner = {
    run(invocation: GitCommandInvocation): Promise<Uint8Array> {
      calls.push(invocation.args.join(" "));
      return Promise.reject(new Error("NETWORK_UNREACHABLE_IN_TEST"));
    },
  };
  const adapter = createSkillSourceAdapterForTest({
    resolveHost,
    httpFetch,
    gitRunner,
    makeTempDirectory: () => Promise.resolve("/tmp/address-rules-fixture"),
    removeDirectory: () => Promise.resolve(),
  });
  return { adapter, calls };
}

async function fetchCode(
  sourceType: SkillSourceType,
  locator: string,
): Promise<{ code: string; calls: string[] }> {
  const { adapter, calls } = recordingAdapter();
  const error = await assertRejects(
    () =>
      adapter.fetchPinnedSource({
        sourceType,
        locator,
        requestedRevision: sourceType === "git" ? "main" : "",
      }),
    SkillSourceAdapterError,
  );
  return { code: error.code, calls };
}

for (const sourceType of ["git", "url"] as const) {
  Deno.test(`a ${sourceType} source on a non-public address is refused before any connection`, async () => {
    for (const locator of refusedLocators) {
      const { code, calls } = await fetchCode(sourceType, locator);
      assertEquals([code, calls], ["SOURCE_ORIGIN_REJECTED", []], locator);
    }
  });

  Deno.test(`a ${sourceType} source on a public address reaches the transport`, async () => {
    const { code, calls } = await fetchCode(
      sourceType,
      "https://skills.example.com/skills.git",
    );
    assertEquals(calls.length, 1);
    assertEquals(code, "SOURCE_UNAVAILABLE");
  });
}

Deno.test("a url source that answers with a redirect is refused without following it", async () => {
  const { code, calls } = await fetchCode(
    "url",
    "https://skills.example.com/archive.tar.gz",
  );
  assertEquals(code, "SOURCE_UNAVAILABLE");
  assertEquals(calls, ["https://skills.example.com/archive.tar.gz"]);
});

Deno.test("a git source fetches with redirects turned off", async () => {
  const seen: string[][] = [];
  const adapter = createSkillSourceAdapterForTest({
    resolveHost,
    gitRunner: {
      run(invocation) {
        seen.push([...invocation.args]);
        return invocation.args[0] === "init"
          ? Promise.resolve(new Uint8Array())
          : Promise.reject(new Error("NETWORK_UNREACHABLE_IN_TEST"));
      },
    },
    makeTempDirectory: () => Promise.resolve("/tmp/address-rules-fixture"),
    removeDirectory: () => Promise.resolve(),
  });
  await assertRejects(() =>
    adapter.fetchPinnedSource({
      sourceType: "git",
      locator: "https://skills.example.com/skills.git",
      requestedRevision: "1".repeat(40),
    })
  );
  const remote = seen.find((args) => args.includes("fetch"));
  assertEquals(remote?.includes("http.followRedirects=false"), true);
});

Deno.test("registering a source holds its address to the outbound rules", async () => {
  const normalize = createSkillSourceLocatorNormalizer(resolveHost);
  for (const locator of refusedLocators) {
    const error = await assertRejects(
      () => normalize(locator),
      SkillSourceAdapterError,
    );
    assertEquals(error.code, "SOURCE_ORIGIN_REJECTED", locator);
  }
  assertEquals(
    await normalize("https://skills.example.com/skills.git"),
    "https://skills.example.com/skills.git",
  );
});

function answersInTurn(...lists: string[][]) {
  let calls = 0;
  const resolve = (_host: string): Promise<readonly string[]> =>
    Promise.resolve(lists[Math.min(calls++, lists.length - 1)]);
  return { resolve, calls: () => calls };
}

const REMOTE_GIT = new Set(["fetch", "ls-remote"]);

Deno.test("a git source looks its host up once and every remote git call dials that address", async () => {
  const dns = answersInTurn(["93.184.216.34"], ["10.0.0.7"]);
  const remote: string[][] = [];
  const adapter = createSkillSourceAdapterForTest({
    resolveHost: dns.resolve,
    gitRunner: {
      run(invocation) {
        const args = [...invocation.args];
        if (args.some((arg) => REMOTE_GIT.has(arg))) remote.push(args);
        if (args.includes("ls-remote")) {
          return Promise.resolve(
            new TextEncoder().encode(`${"1".repeat(40)}\trefs/heads/main\n`),
          );
        }
        if (args[0] === "init" || args.includes("fetch")) {
          return Promise.resolve(new Uint8Array());
        }
        return Promise.reject(new Error("STOP_AFTER_REMOTE_CALLS"));
      },
    },
    makeTempDirectory: () => Promise.resolve("/tmp/address-rules-fixture"),
    removeDirectory: () => Promise.resolve(),
  });
  await assertRejects(() =>
    adapter.fetchPinnedSource({
      sourceType: "git",
      locator: "https://skills.example.com/skills.git",
      requestedRevision: "main",
    })
  );
  assertEquals(dns.calls(), 1);
  assertEquals(remote.length, 2);
  const pin = "http.curloptResolve=skills.example.com:443:93.184.216.34";
  for (const args of remote) {
    assert(args.includes(pin), args.join(" "));
    const launcher = gitLauncherArgs("/srv/r.git", args);
    assertEquals(launcher.slice(2, 4), [
      "https://skills.example.com/skills.git",
      "skills.example.com:443:93.184.216.34",
    ]);
  }
});

Deno.test("a git command to a remote with no pinned address is not run", () => {
  const unpinned = [
    "-c",
    "credential.helper=",
    "-c",
    "core.askPass=",
    "-c",
    "http.followRedirects=false",
    "-c",
    "protocol.version=2",
    "ls-remote",
    "--",
    "https://skills.example.com/skills.git",
    "main",
  ];
  let refused = false;
  try {
    gitLauncherArgs("/srv/r.git", unpinned);
  } catch {
    refused = true;
  }
  assert(refused);
});

for (const sourceType of ["git", "url"] as const) {
  Deno.test(`a ${sourceType} source whose host cannot be looked up gets a retriable code`, async () => {
    const { code, calls } = await fetchCode(
      sourceType,
      "https://missing.example.com/skills.git",
    );
    assertEquals([code, calls], ["SOURCE_HOST_NOT_FOUND", []]);
  });
}

Deno.test("registering a source whose host cannot be looked up names that, not a refusal", async () => {
  const normalize = createSkillSourceLocatorNormalizer(resolveHost);
  const error = await assertRejects(
    () => normalize("https://missing.example.com/skills.git"),
    SkillSourceAdapterError,
  );
  assertEquals(error.code, "SOURCE_HOST_NOT_FOUND");
});

Deno.test("a url source dials only an address it checked when the host answers differently later", async () => {
  const dns = answersInTurn(["93.184.216.34"], ["10.0.0.7"]);
  const adapter = createSkillSourceAdapterForTest({ resolveHost: dns.resolve });
  const error = await assertRejects(
    () =>
      adapter.fetchPinnedSource({
        sourceType: "url",
        locator: "https://skills.example.com/archive.tar.gz",
        requestedRevision: "",
      }),
    SkillSourceAdapterError,
  );
  assertEquals(error.code, "SOURCE_ORIGIN_REJECTED");
  assertEquals(dns.calls(), 2);
});

Deno.test("the production url source fetch is the pinned fetch", async () => {
  const source = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/source-adapters.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert(
    /httpFetch: createPinnedHttpSourceFetch\(nodeResolver\),/.test(source),
  );
});

function answering(events: (res: EventEmitter) => void) {
  return ((
    _options: unknown,
    onResponse: (response: EventEmitter) => void,
  ) => {
    const req = Object.assign(new EventEmitter(), {
      end: () => {
        const res = Object.assign(new EventEmitter(), {
          statusCode: 200,
          statusMessage: "",
          headers: {},
          complete: false,
          destroy: () => res.emit("close"),
        });
        onResponse(res);
        queueMicrotask(() => events(res));
      },
    });
    return req;
  }) as unknown as typeof httpsRequest;
}

Deno.test("a pinned answer cut off before its end is an error, not a short body", async () => {
  const fetcher = createPinnedFetch({
    request: answering((res) => {
      res.emit("data", Buffer.from("part"));
      res.emit("close");
    }),
  });
  const error = await assertRejects(() =>
    fetcher("https://skills.example.com/archive.tar.gz")
  );
  assert(isIncompleteBody(error));
});

Deno.test("a pinned answer stopped at the size cap still returns what was kept", async () => {
  const fetcher = createPinnedFetch({
    maxBodyBytes: 4,
    request: answering((res) => {
      res.emit("data", Buffer.from("abcdefgh"));
    }),
  });
  const response = await fetcher("https://skills.example.com/archive.tar.gz");
  assertEquals(await response.text(), "abcd");
});

Deno.test("a url source whose answer is cut off before its end is a retriable failure", async () => {
  const adapter = createSkillSourceAdapterForTest({
    resolveHost,
    httpFetch: createPinnedHttpSourceFetch(
      resolveHost,
      answering((res) => {
        res.emit("data", Buffer.from("part"));
        res.emit("close");
      }),
    ),
  });
  const error = await assertRejects(
    () =>
      adapter.fetchPinnedSource({
        sourceType: "url",
        locator: "https://skills.example.com/archive.tar.gz",
        requestedRevision: "",
      }),
    SkillSourceAdapterError,
  );
  assertEquals(error.code, "SOURCE_UNAVAILABLE");
});

const nameAnswers: Record<string, string> = {
  "inside.example.com": "10.0.0.7",
  postgres: "172.18.0.5",
};

Deno.test("a host written with a trailing dot is held to the same rules at registration", async () => {
  for (
    const template of [
      "https://postgres./mcp",
      "https://localhost./mcp",
      "https://POSTGRES../mcp",
    ]
  ) {
    assertEquals(
      endpointTemplateProblem(template),
      "endpoint_host_not_public",
      template,
    );
  }
  const policy = createPublicHttpsPolicy(resolveHost);
  for (
    const address of [
      "https://postgres./hook",
      "https://inside.example.com./hook",
      "https://INSIDE.example.com./hook",
    ]
  ) {
    assertEquals((await policy(address)).ok, false, address);
  }
  const normalize = createSkillSourceLocatorNormalizer(resolveHost);
  for (
    const locator of [
      "https://inside.example.com./skills.git",
      "https://skills.example.com./skills.git",
    ]
  ) {
    const error = await assertRejects(
      () => normalize(locator),
      SkillSourceAdapterError,
    );
    assertEquals(error.code, "SOURCE_ORIGIN_REJECTED", locator);
  }
});

function lookupError(
  lookup: (
    host: string,
    options: object,
    callback: (error: (Error & { code?: string }) | null) => void,
  ) => void,
  host: string,
): Promise<string | undefined> {
  return new Promise((done) =>
    lookup(host, {}, (error) => done(error?.code ?? "connected"))
  );
}

Deno.test("a host written with a trailing dot is refused when the connection looks it up", async () => {
  const lookup = (name: string) =>
    nameAnswers[name] === undefined
      ? Promise.reject(new Error("NOT_FOUND_IN_TEST"))
      : Promise.resolve(nameAnswers[name]);
  const mcpLookup = guardedLookup(async (name) => [{
    address: await lookup(name),
    family: 4,
  }]) as unknown as Parameters<typeof lookupError>[0];
  const outboundLookup = createGuardedLookup(async (name) => [
    await lookup(name),
  ]) as unknown as Parameters<typeof lookupError>[0];
  for (
    const host of ["inside.example.com.", "Inside.Example.com.", "postgres."]
  ) {
    assertEquals(await lookupError(mcpLookup, host), EGRESS_REFUSED, host);
    assertEquals(
      await lookupError(outboundLookup, host),
      ADDRESS_REFUSED,
      host,
    );
  }
});
