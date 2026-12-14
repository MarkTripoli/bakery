# 26. Rules that set behaviour

Status: proposed for the owner's agreement (#1524). The rule model, its
evaluation, the stored rules and the switch inside a running pipeline are
built; the settings screen is not.

## Where rules are stored

An organization keeps its account switching rules, organization and pipeline
rules together, in `bakery.organization_account_switching_rules`. An admin
reads them with `GET /v1/account-switching-rules` and replaces the whole list
with `PUT /v1/account-switching-rules` (If-Match with the version once saved,
audited as `accountSwitchingRules.put`). An organization that never saved
rules reads an empty list at version 0, so Bakery never switches accounts.

## What a rule is

A rule says what Bakery does when something happens to a task. It names a
behaviour, where it comes from, the conditions that make it apply and what it
does. Account switching is the first behaviour.

| Field | Meaning |
| --- | --- |
| `behaviour` | `accountSwitching` today. New behaviours add a value, not a second rules system. |
| `scope` | `organization`, or `pipeline` with the pipeline key (bug, feature, ...). |
| `when` | One or more conditions: `usage_limit_reached`, `rate_limited`, `credential_invalid`, `provider_unavailable`. Any one is enough. |
| `switchAccount` | Switch to another allowed account, or stay and wait. |
| `switchTo` | Allowed account kinds, in the order tried: `organization_api_key`, `requester_subscription`. |
| `locked` | Organization rules only. A pipeline cannot change a locked rule. |

The code is `packages/contracts/src/behaviour-rules.ts`.

## How a rule is chosen

It reuses the inheritance and lock idea of
[22-repository-rules.md](22-repository-rules.md):

1. No rule applies: Bakery never switches accounts. Switching is off by default.
2. Only the organization's rules and the running pipeline's rules are read; a
   rule on another pipeline never applies.
3. A locked organization rule wins. Pipeline rules that disagree with it are
   listed in `overriddenByLock`, so the task says the lock won.
4. Otherwise a pipeline rule wins over an unlocked organization rule.
5. When several rules at the deciding level apply, the lowest id decides and
   the others with a different effect are listed in `shadowedRules`.

## When rules are evaluated

When an attempt fails because its account reached its usage limit or its
credential was rejected (`apps/server/src/modules/execution/account-switch.ts`,
called from the worker result), Bakery reads the organization's stored rules
and evaluates them for the task's pipeline, which is its task type (`bug`,
`feature`, ...). An organization with no stored rules is not evaluated and
nothing is recorded.

Each evaluation is recorded on the task in
`bakery.account_switching_decisions`: the outcome (`no_rule`, `stay`,
`switch`), the condition, the rule that applied and where it came from, the
target route and the route continuation when the switch happened, or the
reason it could not. It is audited as `accountSwitching.decided`. A switch
moves only to another account on the same provider and model, and the step is
queued again on the new account.

## Which account a switch moves to

A switch uses the route continuation already built for provider incidents
(`apps/server/src/modules/execution/route-continuation-admit.ts`), so it keeps
the harness, the fencing, the pricing re-pin and the audit record. The target is
the first usable route of the first allowed kind:

- `organization_api_key`: an organization API key route.
- `requester_subscription`: a subscription owned by the person who asked for
  the task. A personal subscription never serves anyone else's task, and an
  unattended run has no requester, so it can only use organization keys.

A paused (`open`) route or one that cannot be priced is skipped. Prices and
spend limits are never required to write or apply a rule; they still apply
where the organization already enforces them.

## Open for the owner

- Who may write organization rules: proposed Admins, as with repository rules.
- Provider terms on moving work between accounts must be checked before a
  switch to a subscription is turned on for anyone.
