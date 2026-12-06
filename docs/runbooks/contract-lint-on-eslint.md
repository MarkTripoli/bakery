# Contract lint on ESLint

The contract-quality rules (`scripts/lint/contract-quality.ts`) run on ESLint
10.16.0 through `packages/lint`.

- `pnpm lint:contracts` lints apps, packages, scripts and tests. It exits 1 on
  any `bakery-contracts/*` finding.
- The rules file has no runtime imports besides `description-quality.ts`, so
  `deno lint` still loads it until Deno is removed.
- ESLint has no hint field, so each message ends with the rule's hint sentence.
- `runContractQuality(filename, source)` in `packages/lint/src/run-plugin.ts` is
  what the tests call.

## Kept dependency: typescript 6.0.3 in packages/lint only

typescript-eslint needs the TypeScript compiler API, and typescript 7 (the root
version) has none. `packages/lint` pins typescript 6.0.3 for its parser, and no
other package may import it.

Drop it when typescript-eslint parses with typescript 7: change the package to
the root typescript, delete the devDependency, run `pnpm install`, and rerun
`pnpm lint:contracts` plus the six contract-lint tests.
