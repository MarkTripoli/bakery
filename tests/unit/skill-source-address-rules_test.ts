import { assertEquals, assertRejects } from "@std/assert";
import {
  createSkillSourceAdapterForTest,
  createSkillSourceLocatorNormalizer,
  type GitCommandInvocation,
  type HttpSourceFetch,
  SkillSourceAdapterError,
  type SkillSourceType,
} from "../../apps/server/src/modules/catalog/source-adapters.ts";
import { createPublicHttpsPolicy } from "../../apps/server/src/platform/telemetry-destinations/address-policy.ts";

const answers: Record<string, readonly string[]> = {
  "skills.example.com": ["93.184.216.34"],
  "inside.example.com": ["10.0.0.7"],
  "mixed.example.com": ["93.184.216.34", "169.254.169.254"],
};

const policy = createPublicHttpsPolicy((host) =>
  answers[host] ? Promise.resolve(answers[host]) : Promise.reject(new Error())
);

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
    addressPolicy: policy,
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
    addressPolicy: policy,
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
  const normalize = createSkillSourceLocatorNormalizer(policy);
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
