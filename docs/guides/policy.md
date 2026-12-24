# Policy

`@ameen/policy` decides what an action request meets with: `allow`, `deny`, `confirm`, `step_up` or `escalate`. It implements the kernel's `PolicyPort` from declarative rule sets, adds built-in limits, keeps rule-set versions, and provides maker–checker approvals and break-glass for changes. It depends on `@ameen/kernel` only. Reasons for the choices: [0018](../decisions/0018-policy-rules-evaluation-and-versions.md), [0019](../decisions/0019-limits.md), [0020](../decisions/0020-maker-checker-and-break-glass.md).

## Wiring (in `server` only)

```ts
const policy = createPolicy({ storage: store.storage, ledger: trust.ledger, identity });
// policy.engine      implements PolicyPort
// policy.ruleSets, policy.approvals, policy.breakGlass
```

| Option | Default | Meaning |
|---|---|---|
| `engine.maxClockDriftMs` | 5 minutes | How far a request's `at` may be from the clock |
| `approvals.pendingMs` | 7 days | How long a change request waits for a decision |
| `approvals.applyWithinMs` | 7 days | How long an approved change may wait to be applied |
| `breakGlass.defaultMs` / `maxMs` | 60 minutes / 4 hours | How long a grant lasts |
| `clock`, `crypto`, `ids` | kernel defaults | Injected in tests |

## A rule set

```json
{
  "schema": 1,
  "version": "2026-12-a",
  "timeZone": "Asia/Dubai",
  "defaultEffect": "deny",
  "rules": [
    { "id": "reads", "when": { "field": "action.access", "op": "eq", "value": "read" }, "effect": "allow" },
    { "id": "writes-confirm", "when": { "field": "action.access", "op": "eq", "value": "write" }, "effect": "confirm" },
    { "id": "large", "when": { "field": "amount.value", "op": "gt", "value": "5000" }, "effect": "step_up", "requiredAuthLevel": "step_up" },
    { "id": "night", "when": { "all": [
        { "field": "action.riskTier", "op": "gte", "value": "high" },
        { "field": "time.clock", "op": "time_between", "value": ["22:00", "06:00"] } ] },
      "effect": "escalate", "queue": "night-desk", "reason": { "code": "outside_hours" } },
    { "id": "anonymous-writes", "when": { "all": [
        { "field": "customer.authLevel", "op": "lt", "value": "authenticated" },
        { "field": "action.access", "op": "neq", "value": "read" } ] }, "effect": "deny" }
  ],
  "limits": [
    { "id": "per-request", "kind": "ceiling", "actions": ["orders.refund"], "max": "10000.00", "currency": "AED" },
    { "id": "per-day", "kind": "velocity", "actions": ["orders.*"], "per": "customer", "windowSeconds": 86400, "maxCount": 5, "maxTotal": "20000.00", "currency": "AED", "effect": "escalate" }
  ]
}
```

**Conditions:** `{ all: [...] }`, `{ any: [...] }`, `{ not: … }`, or `{ field, op, value }`.

**Operators:** `eq`, `neq`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `between`, `exists`, `starts_with`, `ends_with`, `contains`, `time_between`. There are no others and no patterns.

**Fields:** `customer.id`, `customer.authLevel`, `channel.kind`, `channel.address`, `actor.kind`, `actor.id`, `actor.onBehalfOf.kind`, `actor.onBehalfOf.id`, `action.id`, `action.version`, `action.access`, `action.riskTier`, `action.dataClassification`, `action.idempotent`, `strategy.level`, `session.id`, `time.hour`, `time.minute`, `time.dayOfWeek`, `time.date`, `time.clock`, `amount.value`, `amount.currency`, `args.<path>`, `context.<path>`.

`checkRuleSet(json)` returns every problem with its path; `ruleSets.store` refuses a set with any.

**How a decision is reached**

1. Each rule's condition is true, false or unknown (a fact is missing or unusable). A restricting rule applies when true or unknown; an `allow` rule applies only when true.
2. Of the applying rules, the most restrictive effect wins: `deny` > `escalate` > `step_up` > `confirm` > `allow`. Rule order does not matter. No rule applies: `defaultEffect` (`deny` or `escalate`).
3. If that is `allow` or `confirm`, the limits for the action are checked: ceilings, then velocity. A limit that is passed, or cannot be evaluated, turns the decision into `deny` (or the limit's `escalate`).

Amounts are exact decimals written as text. Time fields use the set's `timeZone`.

Every decision carries `policyVersion`, `"<version>@sha-256:<digest>"`, which the action gateway copies into the receipt. With no active rule set, or one that cannot be read, `decide` rejects: there is no decision, and the request is refused.

## Versions and activation

```ts
await policy.ruleSets.store(scope, json, alice);                 // needs policy.propose; a version never changes
await policy.ruleSets.bootstrap(scope, 'v1', bob);               // first activation only; needs policy.approve
const change = await policy.ruleSets.requestActivation(scope, { version: 'v2', reason: '…', maker: alice });
await policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
await policy.approvals.apply(scope, change.id, { by: alice });   // now v2 decides
```

## Maker–checker for other changes

```ts
policy.approvals.register({ kind: 'bindings.change', proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true,
  apply: async (scope, change) => { /* validate change.payload again, then make the change */ } });
const change = await policy.approvals.submit(scope, { kind: 'bindings.change', subject: 'orders-api', payload, reason, maker });
```

The checker must be a different member of staff than the maker and than anyone the maker acted for. What is applied is the stored payload, held by its digest. States: `pending`, `approved`, `rejected`, `applying`, `applied`, `failed`, `expired`. Every step is in the ledger (`approval.*`) before it takes effect.

## Break-glass

```ts
const grant = await policy.breakGlass.open(scope, { principal: alice, kind: 'bindings.change', reason: 'payment provider outage, ticket 4411', expiresInMs: 30 * 60_000 });
await policy.breakGlass.use(scope, grant.id, { principal: alice, changeId: change.id });   // the change is now approved
await policy.approvals.apply(scope, change.id, { by: alice });
```

Needs `break_glass.use` and the kind's propose permission, a reason of at least 10 characters and an expiry of at most 4 hours. It stands in for the second person on the holder's own pending change of a kind that admits it, and for nothing else: not for permissions, validation, the ledger, policy decisions or limits. `break_glass.opened` and `break_glass.used` are written before anything happens.

## Limits of what this does

Velocity counts requests that were authorised, also those that later fail downstream. Amounts in different currencies are not converted; a limit in one currency cannot judge a quantity in another and denies. The engine does not look at an action's own `confirmation` setting; the action gateway combines the two. The platform is designed to support compliance with approval and limit requirements; using it does not by itself make a deployment compliant.
