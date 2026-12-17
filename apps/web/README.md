# Bakery web host

Shared component specimens live in the package Storybook. Start it from the
repository root:

```sh
pnpm install --frozen-lockfile
pnpm --dir packages/ui storybook
```

The web host retains the theme bootstrap and the host-owned Settings navigation
fixture used by its browser contract checks.

Paper and [the design specification](../../docs/technical-design/DESIGN.md)
provide the visual reference. Components use native HTML controls where they
cover the interaction. Product screens own their routing and data calls.

The task inbox retains the current rows while a filter or page query fetches.
Cursor controls stay disabled during placeholder, fetch, offline, reconnecting,
and error states, so a retained page cursor cannot navigate after a failed
refetch. A successful retry enables navigation using the refreshed cursor. Task
run controls preserve an uncertain receipt through a failed parent refresh and
remain disabled until the authoritative task/run identity is valid again.

The API client exposes pinned run admission with a caller-owned idempotency key.
Unknown outcomes require an explicit retry with the same immutable input and
key; late or mismatched receipts do not establish admission. This transport
boundary does not publish a coding preset or provide its plan producer or
executor.
