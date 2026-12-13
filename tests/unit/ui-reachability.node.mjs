import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  browserSurfacePrefixes,
  touchesBrowserSurface,
} from "../../scripts/ci/classify-changes.ts";
import { browserCommands } from "../../scripts/ci/browser-plan.mjs";

const entry = (path, status = "M") => ({ status, paths: [path] });

test("a diff outside the browser surface asks for no browser lane", () => {
  assert.equal(touchesBrowserSurface([entry("docs/runbooks/ci.md")]), false);
  assert.equal(touchesBrowserSurface([entry("apps/server/src/app.ts")]), false);
  assert.equal(touchesBrowserSurface([]), false);
});

test("web, ui, i18n, stylesheets and the browser runner all count as the browser surface", () => {
  for (
    const path of [
      "apps/web/src/pages/library/WorkflowEditorPage.tsx",
      "packages/ui/src/steps.css",
      "packages/i18n/src/en.json",
      "styles/tokens.css",
      "scripts/ci/run-browser-checks.mjs",
      ".github/workflows/ci.yml",
    ]
  ) {
    assert.equal(touchesBrowserSurface([entry(path)]), true, path);
  }
  assert.equal(
    touchesBrowserSurface([{
      status: "R100",
      paths: ["a.md", "apps/web/x.ts"],
    }]),
    true,
  );
});

test("the surface follows the workspace packages apps/web depends on, transitively", () => {
  const prefixes = browserSurfacePrefixes();
  for (
    const prefix of [
      "apps/web/",
      "packages/ui/",
      "packages/i18n/",
      "packages/config/",
      "packages/contracts/",
      "packages/integration-sdk/",
      "packages/integration-jira/",
      "packages/integration-linear/",
      "packages/integration-slack/",
    ]
  ) {
    assert.ok(prefixes.includes(prefix), prefix);
  }
  const web = JSON.parse(readFileSync("apps/web/package.json", "utf8"));
  const packageDirectories = readdirSync("packages")
    .map((name) => ({
      name,
      manifest: JSON.parse(
        readFileSync(`packages/${name}/package.json`, "utf8"),
      ),
    }));
  for (const dependency of Object.keys(web.dependencies)) {
    const owner = packageDirectories.find(({ manifest }) =>
      manifest.name === dependency
    );
    if (owner) {
      assert.ok(prefixes.includes(`packages/${owner.name}/`), dependency);
    }
  }
});

test("a package or root file the web build reads counts as the browser surface", () => {
  for (
    const path of [
      "packages/integration-jira/src/web/mod.ts",
      "packages/integration-slack/src/web/index.ts",
      "packages/contracts/src/task.ts",
      "packages/config/src/sentry.ts",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "package.json",
      "assets/brand/mark.svg",
      "patches/loro-codemirror@0.3.3.patch",
    ]
  ) {
    assert.equal(touchesBrowserSurface([entry(path)]), true, path);
  }
  for (
    const path of [
      "docs/runbooks/ci.md",
      "apps/server/src/app.ts",
      "packages/persistence/src/store.ts",
      "packages/cli/src/main.ts",
    ]
  ) {
    assert.equal(touchesBrowserSurface([entry(path)]), false, path);
  }
});

test("the reachability lane plans one fixture-only sweep command and nothing else", () => {
  assert.deepEqual(browserCommands("reachability", { webSpecs: [] }), [
    { packageDir: "apps/web", mode: "reachability", requireCore: false },
  ]);
});

test("the reachability lane is a cheap hosted required check that no heavy lane relies on", () => {
  const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const job = workflow.jobs.ui_reachability;
  assert.equal(job["runs-on"], "ubuntu-24.04");
  assert.deepEqual(job.needs, ["changes"]);
  assert.match(job.if, /route == 'gate'/);
  assert.match(job.if, /route == 'affected'/);
  assert.match(job.if, /route == 'full'/);
  assert.ok(
    job.steps.some((step) =>
      step.run === "node scripts/ci/run-browser-checks.mjs reachability"
    ),
  );
  assert.ok(workflow.jobs.aggregate.needs.includes("ui_reachability"));
  const policy = JSON.parse(
    readFileSync("scripts/ci/required-checks.json", "utf8"),
  );
  const lane = policy.lanes.find((candidate) =>
    candidate.lane === "ui_reachability"
  );
  assert.equal(lane.job, "ui / reachability sweep");
  assert.equal(lane.pullRequestRequired, true);
  for (const heavy of ["ui_web", "ui_web_b", "ui_web_c", "ui_web_d"]) {
    assert.ok(!workflow.jobs[heavy].if.includes("route == 'gate'"), heavy);
  }
});
