import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  failingStepNames,
  trimJobLog,
} from "../../apps/server/src/modules/integrations/providers/github/actions-log-trim.ts";
import type { GitHubActionsJob } from "../../apps/server/src/modules/integrations/github-app.ts";

const T = "2026-12-20T01:00:00.0000000Z ";

function job(conclusions: Array<[string, string]>): GitHubActionsJob {
  return {
    id: 1,
    name: "unit",
    status: "completed",
    conclusion: "failure",
    steps: conclusions.map(([name, conclusion], i) => ({
      number: i + 1,
      name,
      conclusion,
    })),
  };
}

const JOB = job([["Set up job", "success"], ["Run tests", "failure"]]);

function log(setupLines: number): string {
  const out = [`${T}##[group]Set up job`];
  for (let i = 0; i < setupLines; i++) out.push(`${T}setup noise ${i}`);
  out.push(
    `${T}##[endgroup]`,
    `${T}##[group]Run tests`,
    `${T}not ok 1 - nightly sync`,
    `${T}##[error]Process completed with exit code 1.`,
  );
  return out.join("\n");
}

test("failingStepNames lists steps that concluded failure", () => {
  assertEquals(failingStepNames(JOB), ["Run tests"]);
});

test("a log under the limit is returned whole with no cut", () => {
  const text = log(2);
  const trimmed = trimJobLog(JOB, text, { maxBytes: 10_000 });
  assertEquals(trimmed.cut, false);
  assertEquals(trimmed.text, text);
  assertEquals(trimmed.failingSteps, ["Run tests"]);
});

test("an oversized log keeps only the failing step and states the cut", () => {
  const trimmed = trimJobLog(JOB, log(500), { maxBytes: 1_000 });
  assert(trimmed.cut);
  assert(trimmed.text.startsWith("[log cut: "));
  assert(trimmed.text.includes("not ok 1 - nightly sync"));
  assert(trimmed.text.includes("##[error]Process completed"));
  assert(!trimmed.text.includes("setup noise"));
  assert(trimmed.omittedLines >= 500);
  assertEquals(trimmed.failingSteps, ["Run tests"]);
});

test("a failing step larger than the limit keeps its end and says so", () => {
  const lines = [`${T}##[group]Run tests`];
  for (let i = 0; i < 300; i++) lines.push(`${T}line ${i}`);
  lines.push(`${T}##[error]boom`);
  const trimmed = trimJobLog(JOB, lines.join("\n"), { maxBytes: 600 });
  assert(trimmed.cut);
  assert(trimmed.text.includes("##[error]boom"));
  assert(!trimmed.text.includes("line 0\n"));
  assert(trimmed.text.includes("log cut"));
});

test("no failing steps found keeps the end of the log and states the cut", () => {
  const passing = job([["Set up job", "success"]]);
  const trimmed = trimJobLog(passing, log(500), { maxBytes: 1_000 });
  assert(trimmed.cut);
  assertEquals(trimmed.failingSteps, []);
  assert(trimmed.text.includes("no failing step was named"));
  assert(trimmed.text.includes("##[error]Process completed"));
});
