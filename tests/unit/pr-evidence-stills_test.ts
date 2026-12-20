import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  prEvidenceDirectory,
  prEvidenceStillUrl,
  stillsEvidenceSection,
} from "../../apps/server/src/modules/delivery/pr-evidence-stills.ts";
import { createFetchGitHubAppClient } from "../../apps/server/src/modules/integrations/github-app.ts";
import {
  publishStills,
  withStillsSection,
} from "../../apps/server/src/modules/delivery/pr-evidence-publish.ts";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const EVIDENCE = "fedcba9876543210fedcba9876543210fedcba98";
const input = {
  owner: "MarkTripoli",
  repository: "bakery",
  pullRequestNumber: 2100,
  headSha: HEAD,
  evidenceCommitSha: EVIDENCE,
  stills: [
    { file: "task-phone-dark.png" },
    { file: "task-desktop-dark.png" },
    { file: "task-phone-light.png" },
    { file: "task-desktop-light.png" },
  ],
} as const;

test("the stills live under pr-<number>/<short head sha>", () => {
  assertEquals(prEvidenceDirectory(2100, HEAD), "pr-2100/0123456");
});

test("each still links to a raw URL pinned to the pr-evidence commit", () => {
  assertEquals(
    prEvidenceStillUrl(input, "task-desktop-light.png"),
    `https://raw.githubusercontent.com/MarkTripoli/bakery/${EVIDENCE}/pr-2100/0123456/task-desktop-light.png`,
  );
});

test("the section names the head, orders desktop first and shows four stills", () => {
  const section = stillsEvidenceSection(input);
  assert(section.startsWith(`Stills at ${HEAD}`));
  const lines = section.split("\n").filter((line) => line.startsWith("- "));
  assertEquals(lines.length, 4);
  assert(lines[0]!.startsWith("- Desktop 1440x900, light"));
  assert(lines[1]!.startsWith("- Desktop 1440x900, dark"));
  assert(lines[2]!.startsWith("- Phone 390x844, light"));
  assert(lines[3]!.startsWith("- Phone 390x844, dark"));
  assert(lines.every((line) => line.includes(EVIDENCE)));
  assert(!section.includes("main"));
});

test("no stills means no section", () => {
  assertEquals(stillsEvidenceSection({ ...input, stills: [] }), "");
});

function fakeGithub() {
  const commits: { branch: string; path: string; token: string }[] = [];
  return {
    commits,
    github: {
      commitNewFile: (request: {
        token: string;
        branch: string;
        path: string;
      }) => {
        commits.push({
          branch: request.branch,
          path: request.path,
          token: request.token,
        });
        return Promise.resolve({
          kind: "committed" as const,
          commitSha: EVIDENCE,
        });
      },
    },
  };
}

const publishRequest = {
  token: "t",
  fullName: "MarkTripoli/bakery",
  pullRequestNumber: 2100,
  headSha: HEAD,
  stills: input.stills.map((still) => ({
    file: still.file,
    content: new Uint8Array([1, 2, 3]),
  })),
};

test("publishing commits four stills to pr-evidence and pins the body to the head", async () => {
  const { commits, github } = fakeGithub();
  const section = await publishStills(
    github,
    publishRequest,
    new AbortController().signal,
  );
  assertEquals(commits.length, 4);
  assert(commits.every((commit) => commit.branch === "pr-evidence"));
  assert(commits.every((commit) => commit.path.startsWith("pr-2100/0123456/")));
  const body = withStillsSection("Closes #1", section);
  assert(body.startsWith("Closes #1\n\nStills at " + HEAD));
  for (const view of ["desktop", "phone"]) {
    for (const theme of ["light", "dark"]) {
      assert(
        body.includes(
          `${EVIDENCE}/pr-2100/0123456/task-${view}-${theme}.png`,
        ),
      );
    }
  }
});

test("no stills means nothing is committed and the body is unchanged", async () => {
  const { commits, github } = fakeGithub();
  const section = await publishStills(
    github,
    { ...publishRequest, stills: [] },
    new AbortController().signal,
  );
  assertEquals(section, "");
  assertEquals(commits.length, 0);
  assertEquals(withStillsSection("Closes #1", section), "Closes #1");
});

test("a refused commit fails the publication", async () => {
  let failed = false;
  try {
    await publishStills(
      {
        commitNewFile: () =>
          Promise.resolve({ kind: "refused" as const, status: 422 }),
      },
      publishRequest,
      new AbortController().signal,
    );
  } catch {
    failed = true;
  }
  assert(failed);
});

function contentsClient(
  existing: Uint8Array | null,
  seen: { method: string; url: string }[],
) {
  return createFetchGitHubAppClient((input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    seen.push({ method, url });
    if (method === "PUT") {
      return Promise.resolve(
        existing === null
          ? Response.json({ commit: { sha: EVIDENCE } }, { status: 201 })
          : Response.json({ message: "Invalid request" }, { status: 422 }),
      );
    }
    if (url.includes("/commits?")) {
      return Promise.resolve(Response.json([{ sha: EVIDENCE }]));
    }
    return Promise.resolve(
      Response.json({ content: Buffer.from(existing!).toString("base64") }),
    );
  });
}

const commitRequest = {
  token: "t",
  fullName: "MarkTripoli/bakery",
  branch: "pr-evidence",
  path: "pr-2100/0123456/task-phone-dark.png",
  message: "evidence",
  content: new Uint8Array([1, 2, 3]),
};

test("committing a new file answers with the commit GitHub made", async () => {
  const seen: { method: string; url: string }[] = [];
  const outcome = await contentsClient(null, seen).commitNewFile(
    commitRequest,
    new AbortController().signal,
  );
  assertEquals(outcome, { kind: "committed", commitSha: EVIDENCE });
  assertEquals(seen.map((call) => call.method), ["PUT"]);
});

test("a retry onto an identical existing file succeeds with its commit", async () => {
  const seen: { method: string; url: string }[] = [];
  const outcome = await contentsClient(new Uint8Array([1, 2, 3]), seen)
    .commitNewFile(commitRequest, new AbortController().signal);
  assertEquals(outcome, { kind: "committed", commitSha: EVIDENCE });
  assertEquals(seen.map((call) => call.method), ["PUT", "GET", "GET"]);
});

test("an existing file with other content stays refused", async () => {
  const outcome = await contentsClient(new Uint8Array([9, 9]), [])
    .commitNewFile(commitRequest, new AbortController().signal);
  assertEquals(outcome, { kind: "refused", status: 422 });
});

test("a bad sha, repository or file name is refused", () => {
  for (
    const bad of [
      { ...input, headSha: "abc" },
      { ...input, evidenceCommitSha: "main" },
      { ...input, owner: "a/b" },
      { ...input, pullRequestNumber: 0 },
      { ...input, stills: [{ file: "../x-desktop-light.png" }] },
    ]
  ) {
    let refused = false;
    try {
      stillsEvidenceSection(bad);
    } catch (error) {
      refused = error instanceof RangeError;
    }
    assert(refused);
  }
});
