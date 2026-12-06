# Lint on ESLint

All linting runs on ESLint 10.16.0 through `packages/lint`: the recommended
core and typescript-eslint rule sets (tuned in
`packages/lint/eslint.config.mjs`) plus the contract-quality rules
(`scripts/lint/contract-quality.ts`).

- `pnpm lint:code` lints apps, packages, scripts and tests. It exits 1 on any
  finding, including `bakery-contracts/*`. `pnpm lint` runs it after the format
  check and before the suppression guard.
- Rule exceptions are per-file blocks in the config. Inline `eslint-disable`
  comments are rejected by `pnpm lint:suppressions`.
- ESLint has no hint field, so each message ends with the rule's hint sentence.
- `runContractQuality(filename, source)` in `packages/lint/src/run-plugin.ts` is
  what the tests call.

## Kept dependency: typescript 6.0.3 in packages/lint only

typescript-eslint needs the TypeScript compiler API, and typescript 7 (the root
version) has none. `packages/lint` pins typescript 6.0.3 for its parser, and no
other package may import it.

Drop it when typescript-eslint parses with typescript 7: change the package to
the root typescript, delete the devDependency, run `pnpm install`, and rerun
`pnpm lint:code` plus the six contract-lint tests.
