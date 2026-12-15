# Code mode

Code mode means you write one small script that runs many checks at once and prints a short verdict, instead of making one tool call per check. It saves tokens, it runs the same way twice, and the script itself is the record of what you checked.

Owner goal (2026-12-15): coding, QA and pen-test seats work this way by default.

## When to use it

Use code mode when you would otherwise make three or more similar calls:

- QA acceptance checks: one script per PR that drives every acceptance item and prints pass or fail per item.
- Pen-test probe batteries: the same request against many routes, roles or payloads.
- Gate bundles: fmt, lint, typecheck and the changed test files in one run.
- Evidence capture: stills of several routes, widths and themes in one browser run.
- Sweeps: grep many files, call many endpoints, read many PR states.

Do not use it when:

- You need to look at one result before you know what to do next. Make the call, read it, decide.
- The work is a single command. Wrapping one command in a script adds nothing.
- You are reading code to understand it. Read the code.
- The check already exists as a real test. Run that test.

## Script shape

1. One file in a scratch folder outside the repo: `/home/marktripoli/Development/bakery-wt/.scratch/<branch>/`. Never commit it, unless it grows into a real test (recipe E).
2. Inputs are a data table at the top: rows of case name, input and expected result. Adding a case means adding a row.
3. Run cases in parallel: `Promise.all` in Node, `xargs -P 4` in shell. Keep parallelism at 4 or less on shared hosts.
4. Every case has a timeout. A hung case is a failure with the reason "timeout", not a hung script.
5. Output is capped: one summary line, then a table, then detail for failing cases only. Cut each detail to about 20 lines.
6. The exit code is the number of failures, capped at 100. Zero means all passed.
7. No sleeps. When you must wait, poll with a deadline (see Determinism).

A skeleton in Node (run with `node --experimental-strip-types` or as plain `.mjs`):

```js
const cases = [
  { name: "health", url: "/api/health", want: 200 },
  { name: "unknown route", url: "/api/nope", want: 404 },
];

const withTimeout = (ms, p) =>
  Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

const results = await Promise.all(cases.map(async (c) => {
  try {
    const res = await withTimeout(10_000, fetch(process.env.BASE + c.url));
    return { ...c, got: res.status, ok: res.status === c.want };
  } catch (e) {
    return { ...c, got: String(e.message), ok: false };
  }
}));

const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
console.table(results.map(({ name, want, got, ok }) => ({ name, want, got, ok })));
process.exit(Math.min(failed.length, 100));
```

## Recipes

### A. API probe battery (authz matrix)

Rows are role x route x method x expected status. Log in once per role, keep the session cookies in memory, then fire every row.

```js
const roles = { owner: "owner@fixture.test", member: "member@fixture.test", anon: null };
const matrix = [
  ["owner", "GET", "/api/organizations/current/members", 200],
  ["member", "GET", "/api/organizations/current/members", 200],
  ["member", "DELETE", "/api/organizations/current/members/m2", 403],
  ["anon", "GET", "/api/organizations/current/members", 401],
];
```

Build the cookie per role from the seeded fixture users of your own stack. Print one row per case: role, method, route, want, got. A wrong status is a failure; so is a 500 anywhere. For pen-test batteries see Security below before you print anything.

### B. Playwright multi-route sweep

Put every route in one spec as a table and run the spec once:

```ts
const routes = ["/tasks", "/machines", "/settings/members"];
for (const route of routes) {
  test(`loads ${route}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(route);
    await expect(page.getByRole("main")).toBeVisible();
    expect(errors).toEqual([]);
  });
}
```

Run it with `--workers=2 --reporter=line` locally (`--workers=4` on linux-desktop) and narrow with `--grep`. The line reporter prints one line per test and full detail only for failures.

### C. Gate bundle on the least-loaded host

```sh
/home/marktripoli/Development/bakery-rig/bin/any-run -C "$WT" --dirty cmd '
  fail=0
  pnpm fmt:check >/tmp/fmt.log 2>&1 || { fail=$((fail+1)); echo "FAIL fmt"; tail -20 /tmp/fmt.log; }
  pnpm lint >/tmp/lint.log 2>&1 || { fail=$((fail+1)); echo "FAIL lint"; tail -20 /tmp/lint.log; }
  pnpm typecheck >/tmp/tc.log 2>&1 || { fail=$((fail+1)); echo "FAIL typecheck"; tail -20 /tmp/tc.log; }
  pnpm test:unit -- tests/unit/my_change_test.ts >/tmp/unit.log 2>&1 || { fail=$((fail+1)); echo "FAIL unit"; tail -20 /tmp/unit.log; }
  echo "failures: $fail"; exit $fail'
```

`any-run` picks the least-loaded owner host. Use `desktop-run` or `agx32-run` directly when you are told to; never agx64 unless `any-run` chose it. Run only the test files that cover the change.

### D. Stills: routes x widths x themes in one run

One spec, three nested tables, one screenshot per combination:

```ts
const routes = ["/tasks", "/machines"];
const widths = [{ w: 1440, h: 900 }, { w: 390, h: 844 }];
const themes = ["light", "dark"] as const;
for (const route of routes) for (const { w, h } of widths) for (const theme of themes) {
  test(`still ${route} ${w} ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: w, height: h });
    await page.goto(route);
    await expect(page.getByRole("main")).toBeVisible();
    await page.screenshot({ path: `out/${route.slice(1).replaceAll("/", "-")}-${w}-${theme}.png`, fullPage: true });
  });
}
```

Capture only the states the PR changes, at most 8 per round. Then open each PNG yourself before you post it.

### E. Promote a probe into a real test

A probe earns a place in the repo when it caught a real bug or proves an acceptance item that could regress. Then:

1. Move the cases into the matching lane under `tests/` (`tests/unit`, `tests/integration`, `tests/browser` or `tests/e2e`), using that lane's helpers and fixtures.
2. Keep the data table; turn each row into a named test case.
3. Drop the custom summary and exit code. The test runner reports.
4. Check it fails without the fix, then passes with it.
5. Pen-test probes are never promoted as-is. Write a plain behaviour test ("a member cannot remove another member") that says nothing about how to attack the product.

## Determinism

- Fixed inputs: seeded fixtures, fixed ids, fixed clock where the code allows it, fixed random seed. No data from the live preview.
- No `sleep`. Wait for a condition with a deadline: check, wait a short tick, check again, give up after N seconds with a clear "timeout waiting for X".
- Your own stack: run `/home/marktripoli/Development/bakery-rig/bin/stack-gate` first and stop if it fails. One compose project named after your branch (`docs/runbooks/worktree-dev-stack.md`).
- Teardown in a trap, so it runs on failure too:

```sh
/home/marktripoli/Development/bakery-rig/bin/stack-gate || exit 1
project="rig-$(basename "$WT")"
trap 'docker compose -p "$project" down -v >/dev/null 2>&1' EXIT
```

- Kill only the processes your script started. Record their pids.
- Never print secrets: no env dumps, no tokens, no cookies, no auth headers in output or logs. Print the status and a redacted body.
- The same script run twice on the same SHA gives the same table. If it does not, fix the script before you trust either run.

## Security

The repository is public. Pen-test work follows these rules:

- Findings never go into the repo, an issue, a PR, a commit message, a branch name or a GitHub comment.
- Probe scripts and their output stay in the scratch folder, off GitHub. Delete them when the finding is fixed.
- Report each finding privately to orch-pm, with the script and its output.
- A fix PR describes the behaviour it adds ("members cannot remove other members"), not the weakness it closes.

## Reporting

Post the summary and the table, not the raw log. Put the command, exit code and short SHA under it, as the evidence rules in `CLAUDE.md` ask. When a case fails, paste only that case's detail.
