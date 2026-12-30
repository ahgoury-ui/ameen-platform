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

1. Each rule's condition is true, false or unknown (a fact is missing, of another type than the rule's value, or unusable). A restricting rule applies when true or unknown; an `allow` rule applies only when true. A rule value `true` needs a boolean fact; a number or a text in decimal form (`-12`, `100.50`) needs a number or such a text and compares by value; any other text needs a text. `"5 "` or `"1e3"` against a number is unknown, not unequal.
2. Of the applying rules, the most restrictive effect wins: `deny` > `escalate` > `step_up` > `confirm` > `allow`. Rule order does not matter. No rule applies: `defaultEffect` (`deny` or `escalate`).
3. If that is `allow` or `confirm`, every limit for the action is checked, ceilings and velocity. A limit that is passed turns the decision into its effect (`deny` or `escalate`), the most restrictive of all that were passed; one that cannot be evaluated denies. A velocity counter that cannot be read is `unavailable`.

Bounds that keep one decision small: a rule set lists at most 20 000 values and is at most 262 144 characters; a list in a request longer than 64 elements or a text longer than 4096 characters is not compared by any operator but `exists` (unknown); a decision that would compare more than 100 000 values is `unavailable`.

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

A request records the version that was active when it was made and is applied only while that is still the active one; an approval overtaken by another activation is void (`policy.rule_set.activation_void`).

## The effect of a change on past requests

Before anybody approves rules that replace others, the platform shows what they would have done to the requests of the last days. The rules in force and the proposed ones both decide the past once more, through the same code that decides a request. Nothing is carried out, no counter moves, no model is asked. Design and reasons: decision [0121](../decisions/0121-the-effect-of-a-rule-change.md).

| Said | Means |
|---|---|
| `unknown` | it cannot be told, and why: nothing is remembered of the request (`facts`), a rule reads something that is not kept (`argument`, with the names in `fields`), or it is not known how much of a limit was used (`limit`). Never counted as the same |
| `different` | another answer for the customer: the effect, the sign-in that is needed, a second person or the queue; in groups, each with the rules behind both answers |
| `same` | the same in every case that is possible |
| `notLooked`, `period.cut` | what was left out, and why: too many requests, too many records, no more time, or records that are gone |

- **What is remembered.** The gateway hands each first decision to `createDecisionFacts` after the request has its outcome. It keeps numbers, dates, choices and amounts that are not personal, and of amounts under a class of a pack's own only the quantity of the action, not an income or a debt; people and sessions as digests; of every text the name only. So a rule about a text cannot be tried. A customer never waits for this, and a loss is seen as `facts`.
- **How long.** 90 days, less with the retention rule `decision-facts`. An erasure removes the facts of a person.
- **Bounds.** 1 to 90 days, 30 unless asked otherwise; the newest 5,000 requests; one effect at a time for a tenant.
- **With the approval.** An effect holds for these proposed rules and these rules in force, for a day. It covers 30 days or more, or all there is of them; a shorter one (`forApproval: false`) is a look and does not count. Without one an approval is refused (`effect_missing`), in a bundle, for a connected system and with break-glass too. Only where the ledger shows no decision of the last 90 days it is approved without, and the ledger says that there was none (`policy.effect.no_history`).

`policy.ruleSets.beforeApproval(check)` is where the server puts that condition. Without it a rule set is approved as any other change.

## Maker–checker for other changes

```ts
policy.approvals.register({ kind: 'bindings.change', proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: true,
  subjectOf: (payload) => `binding:${payload.id}`,   // what the change is about, read from its content, never from the submitter
  apply: async (scope, change) => { /* validate change.payload again, then make the change */ } });
const change = await policy.approvals.submit(scope, { kind: 'bindings.change', payload, reason, maker });
```

The maker is a member of staff, or a credential a member of staff answers for (an API key they issued, an agent acting for them; identity puts that person on the principal as `responsible`). A maker with no person behind it is refused. The checker is a member of staff signed in as themselves, and must be a different person than the maker and than the person behind the maker's credential. An application that has not ended after 15 minutes is marked `failed` (`interrupted`) at the next attempt and is not run again; if it finishes after all, `approval.applied_late` says so. A kind's `apply` must therefore write only if what the change was approved against is still in force. What is applied is the stored payload, held by its digest. States: `pending`, `approved`, `rejected`, `applying`, `applied`, `failed`, `expired`. Every step is in the ledger (`approval.*`) before it takes effect. A kind may add `permits(scope, who, payload, as)`: further conditions on the maker when the change is submitted and on the checker when it is approved. Which changes of the platform need a second person is in decision [0061](../decisions/0061-which-changes-need-a-second-person.md).

## Break-glass

```ts
const grant = await policy.breakGlass.open(scope, { principal: alice, kind: 'bindings.change', reason: 'payment provider outage, ticket 4411', expiresInMs: 30 * 60_000 });
await policy.breakGlass.use(scope, grant.id, { principal: alice, changeId: change.id });   // the change is now approved
await policy.approvals.apply(scope, change.id, { by: alice });
```

Needs `break_glass.use` and the kind's propose permission, a reason of at least 10 characters and an expiry of at most 4 hours. Of the built-in roles only one holds both for a rule set; a person who holds two roles that together carry them can open a grant too, so look at what a person holds in sum. It stands in for the second person on the holder's own pending change of a kind that admits it, and for nothing else: not for permissions, validation, the ledger, policy decisions or limits. `break_glass.opened` and `break_glass.used` are written before anything happens. A change approved this way is applied by the grant's holder before the grant expires or is closed, or not at all.

Every grant that was used waits for a review: `breakGlass.list(scope, { review: 'due' })`, then `breakGlass.review(scope, id, { principal, justified, note })` by a member of staff with `break_glass.review` who is not the one who used it, once the grant is over.

## Limits of what this does

Velocity counts requests that were authorised, also those that later fail downstream. A request is counted once per `requestId`, caller and arguments; the action gateway must make ids unique and prevent a second execution under one id. Many simultaneous requests under one per-tenant velocity limit are partly refused as `unavailable` (28 of 60 in one measurement). A limit that gains a total is `limit_unevaluable` until entries counted without an amount have left its period. A quantity below zero cannot be counted by any limit and denies. A confirmation decided under another session or actor than its request is counted again. Two people who agree, or one person with two accounts at the identity provider, pass maker–checker. Amounts in different currencies are not converted; a limit in one currency cannot judge a quantity in another and denies. The engine does not look at an action's own `confirmation` setting; the action gateway combines the two. The platform is designed to support compliance with approval and limit requirements; using it does not by itself make a deployment compliant.
