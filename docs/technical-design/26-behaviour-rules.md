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

## Label rules

A label rule gives one label a meaning Bakery acts on (#1757). The orchestrator
chose the starting set for the first slice: label names are free-form, and each
rule maps one name to one or more of five behaviours. `route` sends the item to
a team or agent, `priority` ranks it top, high, low or bottom, `mergeGate`
holds a merge until the label is present, `needsOwnerInput` stops the item
until the label is removed, and `triggerWorkflow` starts a workflow.

Rules live in `bakery.label_rules`, one row per label name per organization,
compared without case. An admin lists them a cursor page at a time with
`GET /v1/label-rules`, reads one with `GET /v1/label-rules/{id}`, creates one
with `POST /v1/label-rules`, and changes or disables one with
`PATCH /v1/label-rules/{id}` (If-Match). Creates and changes are audited.

`evaluateLabels` in `@bakery/contracts/label-rules` turns the labels on an
item into what Bakery does and names the rule behind each effect.
`checkLabelMergeGates` fails a merge for each merge-gate rule whose label is
missing, naming the rule. A label added by a workspace member always counts. A
label added on a linked host counts for `mergeGate` and `triggerWorkflow`
only when its login is in the rule's `trustedActors`; otherwise the behaviour
is ignored and listed with the reason `actor_not_trusted`.

### Applying label rules

`applyLabelRules` (`apps/server/src/modules/agents/label-rule-apply.ts`)
evaluates an item's labels and keeps what the rules did in
`bakery.label_rule_item_states`, one row per item: the labels with who
applied them, the effects, a priority ordinal and whether the item is held.
Each change from the stored effects is one `labelRule.applied` domain event
naming the item, the action, the rule and the label. That event is the run
history entry. The actions are `ranked`, `rank_cleared`, `held`,
`resumed`, `routed`, `route_cleared`, `workflow_triggered`,
`merge_gate_passed`, `merge_gate_failed` and `behaviour_ignored`.

- Linked issues are applied on every ticket sync step, before admission or
  recheck. Who applied a gating label is read from the issue's events, so a
  login outside the rule's trusted actors cannot gate or start anything.
- `priority` orders the known tickets a sync step looks at: top, high,
  unranked, low, bottom.
- `needsOwnerInput` makes the ticket's `not_held` readiness check wait with
  the label and rule as evidence, so the existing recheck pauses the request,
  and removing the label resumes it. A `held` event tells the organization's
  admins through a `label_hold` notification on the task's latest run.
- `triggerWorkflow` fires the named workflow's live `work_item.labeled`
  start through the workflow start firing (#36). The event records the outcome.
- `mergeGate` is checked when a merge entry is admitted: a missing label on
  the run's task or its linked tickets refuses the entry with
  `label_gate_missing` and the rule names.
- `route` is recorded on the item. Label routing (#31) still picks
  repositories by provider label id.

Not built yet: label writes on Bakery's own tasks (tasks carry no labels
today), two-way label sync with GitHub and GitLab, and the settings screen and
board marks.
