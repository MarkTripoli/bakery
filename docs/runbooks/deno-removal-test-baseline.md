# Test counts per lane before the Deno removal

The counts each lane reported on main before epic #139 (Deno to Node.js 24 LTS)
started. Later slices keep these counts: a slice that moves a lane to a new
runner must show the same passed count or say why it changed.

Source: CI run 47589296749, push to main at cdc66b4bc, read from each job's log.

| lane (job)                           | runner           | passed       | failed | note                                                                                                           |
| ------------------------------------ | ---------------- | ------------ | ------ | -------------------------------------------------------------------------------------------------------------- |
| unit (fast / focused unit)           | GitHub Actions   | 4206         | 0      |                                                                                                                |
| unit (fast / focused unit b)         | GitHub Actions   | 3637         | 0      |                                                                                                                |
| backend rails (fast / backend rails) | GitHub Actions   | 489          | 0      | plus 26 in the second rails pass                                                                               |
| provider conformance                 | GitHub Actions   | 190          | 0      |                                                                                                                |
| contract descriptions                | GitHub Actions   | 95           | 0      |                                                                                                                |
| contract descriptions b              | GitHub Actions   | 128          | 0      |                                                                                                                |
| contract descriptions c              | GitHub Actions   | 178          | 0      |                                                                                                                |
| ui architecture rules and debt       | GitHub Actions   | 257          | 0      | node --test, 259 tests                                                                                         |
| ui catalog and storybook             | GitHub Actions   | 28           | 0      | node --test                                                                                                    |
| storybook browser                    | bakery-hetzner-5 | 384          | 0      |                                                                                                                |
| web shell browser (shard 1)          | bakery-hetzner-2 | 25           | 0      |                                                                                                                |
| auth browser                         | bakery-hetzner-4 | 15           | 0      |                                                                                                                |
| web shell browser b, c, d            | bakery-hetzner-4 | none printed | 0      | shards 2 to 4 print no Playwright total                                                                        |
| full integration                     | bakery-hetzner-1 | 3520         | 2      | 3 ignored; the 2 failures were runner slowness and an undiagnosable compose exit, both passing on a quiet host |

Under Node 24.23.0, on the slice 1 branch: the browser node --test files
(browser-gates, browser-workflow, browser-ordering) pass 29 of 29, and the unit
files that carry the Node pin pass.

## Running the test files under Node

`scripts/node-test/register.mjs` runs the test files under `node --test`: a
resolve hook reads the import map in `deno.json`, and a shim covers the `Deno.*`
calls the tests make. The shim has no `Deno.test`; every file registers with
`node:test`.

```
BAKERY_ROOT=$PWD node --experimental-transform-types --no-warnings \
  --import ./scripts/node-test/register.mjs \
  --test --test-force-exit --test-concurrency=3 'tests/unit/*_test.ts'
```

`--test-force-exit` matches `deno test`, which exits when the last test ends and
ignores timers a test left running.

## Kept dependency: @jsr/std__assert

The tests import `jsr:@std/assert`, and 47 files under `tests/helpers` do too.
They keep that import unchanged: under Node the resolve hook maps it to the npm
build of the same package, `@jsr/std__assert`. It is a deliberate, kept
dependency of the test runner, pinned to an exact version with the integrity
hash in `pnpm-lock.yaml`, and `.npmrc` points only the `@jsr` scope at
`https://npm.jsr.io`; every other package still comes from the default registry.

## Kept dependency: esbuild

The Node test runner loads `.tsx` files (apps/web components that tests import) through a load hook in `scripts/node-test/resolve-hooks.mjs`. The hook calls esbuild with the automatic JSX runtime, the same setting as `jsx: react-jsx` in apps/web/tsconfig.json. It is a deliberate kept root devDependency pinned exactly at 0.28.2, the version vite already resolves, so the lockfile gains no new package.
