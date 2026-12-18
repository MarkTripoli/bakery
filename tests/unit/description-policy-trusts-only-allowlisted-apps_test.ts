import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import {
  type Author,
  decide,
  parseTrustedApps,
} from "../../scripts/authoring/maintainer-gate.ts";

const run = promisify(execFile);
const ourSlug = "bakery-mini1-omarchy-tail3a2c06-ts";
const ourBotUserId = 362558651;
const loadApps = async () =>
  parseTrustedApps(await readFile(".github/trusted-apps.json", "utf8"));

const ourApp: Author = {
  login: `${ourSlug}[bot]`,
  type: "Bot",
  id: ourBotUserId,
  permission: "none",
};

test("the allowlist names Bakery's own app by slug, app id and bot user id", async () => {
  assertEquals(
    (await loadApps()).map(({ slug, appId, botUserId }) => ({
      slug,
      appId,
      botUserId,
    })),
    [{ slug: ourSlug, appId: 5974097, botUserId: ourBotUserId }],
  );
});

test("Bakery's own app passes with no collaborator access", async () => {
  assert(decide(ourApp, await loadApps()).allowed);
});

test("a collaborator with write access passes and a reader does not", async () => {
  const apps = await loadApps();
  const human = {
    login: "maintainer",
    type: "User",
    id: 1,
    permission: "write",
  };
  assert(decide(human, apps).allowed);
  assert(!decide({ ...human, permission: "read" }, apps).allowed);
});

test("outsiders, other bots and look-alikes fail closed", async () => {
  const apps = await loadApps();
  const denied: Author[] = [
    { login: "outsider", type: "User", id: 42, permission: "none" },
    { login: "renovate[bot]", type: "Bot", id: 29139614, permission: "none" },
    { ...ourApp, id: 99999999 },
    { ...ourApp, login: `${ourSlug}-evil[bot]`, id: 99999999 },
    { ...ourApp, login: `${ourSlug}[bot]x` },
    { ...ourApp, login: ourSlug },
    { ...ourApp, type: "User" },
    { ...ourApp, type: "Organization" },
  ];
  for (const author of denied) {
    const result = decide(author, apps);
    assert(!result.allowed, `${JSON.stringify(author)} must be denied`);
    assert(result.why.startsWith("outside contributor"));
  }
});

test("a malformed allowlist entry is rejected", () => {
  assertThrows(() => parseTrustedApps('{"apps":[{"slug":"x"}]}'));
  assertThrows(() => parseTrustedApps('{"apps":{}}'));
});

test("the gate script decides from the environment the workflow passes", async () => {
  const gate = (author: Author) =>
    run(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "scripts/authoring/maintainer-gate.ts",
    ], {
      env: {
        PATH: process.env.PATH ?? "",
        AUTHOR: author.login,
        AUTHOR_TYPE: author.type,
        AUTHOR_ID: String(author.id),
        LEVEL: author.permission,
        TRUSTED_APPS: ".github/trusted-apps.json",
      },
    }).then(({ stdout }) => JSON.parse(stdout).allowed);
  assertEquals(await gate(ourApp), true);
  assertEquals(await gate({ ...ourApp, id: 1 }), false);
  assertEquals(
    await gate({ login: "outsider", type: "User", id: 42, permission: "none" }),
    false,
  );
});

test("both description-policy jobs gate through the script from the trusted checkout", async () => {
  const workflow = await readFile(
    ".github/workflows/description-policy.yml",
    "utf8",
  );
  const [, issueJob, prJob] = workflow.split(/^ {2}(?:issue|pull-request):\n/m);
  const prJobOnly = prJob.split(/^ {2}verification:\n/m)[0];
  for (
    const [job, ref] of [[issueJob, "github.sha"], [
      prJobOnly,
      "github.event.pull_request.base.sha",
    ]]
  ) {
    const checkout = job.indexOf("actions/checkout@");
    const gate = job.indexOf("- name: Maintainers only");
    assert(checkout >= 0 && checkout < gate, "checkout runs before the gate");
    assert(job.includes(`ref: ${"$"}{{ ${ref} }}`), `checkout pins ${ref}`);
    assert(job.includes("scripts/authoring/maintainer-gate.ts"));
    assert(job.includes("user.type }}") && job.includes("user.id }}"));
    assert(!/\[bot\]/.test(job), "the workflow never matches on a name suffix");
  }
  assert(
    prJobOnly.includes('echo "::error::$why"\n            exit 1'),
    "a denied PR fails the job",
  );
});
