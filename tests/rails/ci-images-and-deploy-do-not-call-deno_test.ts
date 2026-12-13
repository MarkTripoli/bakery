import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

const scannedPathspecs = [
  ".github/workflows",
  ".devcontainer",
  "scripts/deploy",
  "infra",
  ":(glob)**/Dockerfile",
  ":(glob)**/*.Dockerfile",
  ":(glob)**/Dockerfile.*",
];

const denoAllowedUntilRemoved: Record<string, string> = {
  ".github/workflows/ci.yml#rails":
    "codex-test-credentials and harness-git-survives-a-path-change spawn a deno run child, and lane-home-isolation asks deno info when DENO_DIR is unset (#1448)",
  ".github/workflows/ci.yml#recovery":
    "fixed-coding-preset, external-effect-executor and materialize-authorized-skills-worker-cache spawn deno run children (#1448)",
  ".github/workflows/ci.yml#e2e":
    "no test spawns deno, but the compose stacks stay unproven without it until a CI run shows it unneeded",
  "apps/worker/Dockerfile":
    "the worker runs deno check on customer repositories; owner decision pending, it stays",
  "scripts/deploy/bootstrap-host.sh":
    "the native worker on the host runs deno check on customer repositories; owner decision pending, it stays",
};

const denoUse = /\bdeno\b|denoland|\bDENO_[A-Z_]+/i;
const denoAbsenceAssertion = /!\s*command\s+-v\s+deno\b/;
const commentLine = /^\s*(#|\/\/)/;
const workflowJob = /^ {2}([A-Za-z0-9_-]+):\s*$/;
const jobsSection = /^jobs:\s*$/;
const topLevelKey = /^[A-Za-z0-9_"'-]+:/;

type DenoHit = { key: string; line: number; text: string };

function callsDeno(text: string): boolean {
  if (commentLine.test(text)) return false;
  return denoUse.test(text.replace(denoAbsenceAssertion, ""));
}

function denoHitsIn(path: string, source: string): DenoHit[] {
  const isWorkflow = path.startsWith(".github/workflows/");
  let inJobs = false;
  let job = "";
  const hits: DenoHit[] = [];
  source.split("\n").forEach((text, index) => {
    if (isWorkflow && topLevelKey.test(text)) {
      inJobs = jobsSection.test(text);
      job = "";
    }
    const jobMatch = isWorkflow && inJobs ? workflowJob.exec(text) : null;
    if (jobMatch) job = jobMatch[1];
    if (!callsDeno(text)) return;
    const key = isWorkflow && job ? `${path}#${job}` : path;
    hits.push({ key, line: index + 1, text: text.trim() });
  });
  return hits;
}

function scannedFiles(): string[] {
  const listed = execFileSync("git", [
    "ls-files",
    "-z",
    "--",
    ...scannedPathspecs,
  ], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  return listed.split("\0").filter((path) => path.length > 0);
}

function repositoryDenoHits(): DenoHit[] {
  return scannedFiles().flatMap((path) =>
    denoHitsIn(path, readFileSync(repositoryRoot + path, "utf8"))
  );
}

test("no workflow, image, dev container or deploy script installs or calls deno outside the allowlist", () => {
  const unlisted = repositoryDenoHits()
    .filter((hit) => !(hit.key in denoAllowedUntilRemoved))
    .map((hit) => `${hit.key}:${hit.line}: ${hit.text}`);
  assertEquals(unlisted, []);
});

test("every allowlist entry still names a real Deno use, so the list only shrinks", () => {
  const usedKeys = new Set(repositoryDenoHits().map((hit) => hit.key));
  const stale = Object.keys(denoAllowedUntilRemoved).filter((key) =>
    !usedKeys.has(key)
  );
  assertEquals(stale, []);
});

test("the scan covers workflows, Dockerfiles and deploy scripts", () => {
  const files = scannedFiles();
  assert(files.some((path) => path.startsWith(".github/workflows/")));
  assert(files.includes("apps/server/Dockerfile"));
  assert(files.includes("infra/railway/inngest.Dockerfile"));
  assert(files.some((path) => path.startsWith("scripts/deploy/")));
});

test("the matcher catches installs and calls and ignores comments and absence checks", () => {
  const caught = [
    "      - uses: denoland/setup-deno@abc",
    "        run: deno task check",
    "RUN curl -fsSL https://deno.land/install.sh | sh",
    "exec deno run --allow-read main.ts",
    "ENV DENO_DIR=/cache",
    "COPY --from=tools /deno /usr/bin/deno",
  ];
  const ignored = [
    "        # Deno's node:child_process reads it on every spawn.",
    "    && ! command -v deno",
    "RUN node --version",
    "// deno used to run here",
  ];
  assertEquals(caught.filter((text) => !callsDeno(text)), []);
  assertEquals(ignored.filter(callsDeno), []);
});

test("workflow hits are keyed by the job that holds them", () => {
  const workflow = [
    "jobs:",
    "  lint:",
    "    steps:",
    "      - run: pnpm lint",
    "  e2e:",
    "    steps:",
    "      - uses: denoland/setup-deno@abc",
  ].join("\n");
  assertEquals(
    denoHitsIn(".github/workflows/sample.yml", workflow).map((hit) => hit.key),
    [".github/workflows/sample.yml#e2e"],
  );
});

test("trigger keys under on: are not jobs, so a deno path filter is keyed by file", () => {
  const workflow = [
    "on:",
    "  pull_request:",
    "    paths:",
    "      - deno.json",
    "jobs:",
    "  lint:",
    "    steps:",
    "      - run: pnpm lint",
  ].join("\n");
  assertEquals(
    denoHitsIn(".github/workflows/sample.yml", workflow).map((hit) => hit.key),
    [".github/workflows/sample.yml"],
  );
});
