# 0018 — Policy rules: schema, evaluation, precedence and versions

Date: 2026-12-24. Work package: WP04.

## A rule set is data

A rule set is one JSON document: `schema: 1`, a `version`, `rules`, optional `limits`, `timeZone`, `defaultEffect` and a quantity binding. A rule is `{ id, when, effect }` with `effect` one of `allow`, `deny`, `confirm`, `step_up`, `escalate`.

- **No code.** There is no `eval`, no `Function`, no expression language and no template. `when` is a tree of `all`, `any`, `not` and comparisons `{ field, op, value }`.
- **A fixed operator set:** `eq`, `neq`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `between`, `exists`, `starts_with`, `ends_with`, `contains`, `time_between`. A rule set cannot add one. **There is no regular-expression operator**: an author-supplied pattern is a way to stall the evaluator, and prefix, suffix and membership cover the cases the reference system used patterns for.
- **A fixed field table:** `customer.id`, `customer.authLevel`, `channel.kind`, `channel.address`, `actor.*`, `action.id|version|access|riskTier|dataClassification|idempotent`, `strategy.level`, `session.id`, `time.hour|minute|dayOfWeek|date|clock`, `amount.value`, `amount.currency`, and the open paths `args.<path>` and `context.<path>`. Each fixed field has a type, and the loader refuses an operator or a value that does not fit it (`gt` on a text, a risk tier that does not exist, a level that is not a level). Ordered kinds (auth level, risk tier, autonomy level) compare by their order in the kernel.
- **Validated whole, strictly, twice:** when stored and again when loaded for a decision. Unknown members are refused anywhere, so a misspelt `effect` or `when` is an error and not an ignored key. Bounds: 500 rules, 100 limits, conditions 8 deep, 64 children per node, 5000 nodes per set.

## What a missing or unusable fact means

Evaluation is **three-valued**: a comparison is true, false or *unknown* (the field is absent, of the wrong type, or not comparable, such as an amount that is not a decimal). `not unknown` is unknown; `all` is false if any child is false, else unknown if any is unknown; `any` is true if any child is true, else unknown if any is unknown. `exists` is always true or false.

- A rule with a **restricting** effect (`deny`, `escalate`, `step_up`, `confirm`) whose condition is unknown **applies**, with the reason `rule_unevaluable`. Leaving an argument out, or sending it in a form the rule cannot read, must not get a request past a restriction.
- An **`allow`** rule whose condition is unknown **does not apply**. What cannot be evaluated never allows.

Both directions fail closed. The cost is that a `deny` rule on an optional argument fires when the argument is absent; an author who means "only when present" writes `all: [exists, …]`.

## Precedence and default

Of the rules that apply, **the most restrictive effect wins: `deny` > `escalate` > `step_up` > `confirm` > `allow`**, whatever the order of the rules in the document. Order never decides, so inserting a rule cannot silently unshadow another. When no rule applies, the effect is `defaultEffect`, which can be `deny` (the default) or `escalate` and nothing else: a rule set cannot allow by default. A `step_up` rule does not apply to a customer already at its `requiredAuthLevel`. The decision lists the reasons of the winning rules (at most 8); an allow names the rule that allowed.

The engine does not read the action's own `confirmation` setting. Combining the action definition with the decision (an action that always confirms) is the action gateway's work (WP06).

## Numbers and time

- **Exact decimals.** Amounts and thresholds are decimal texts (up to 30 integer and 12 fraction digits) held as `BigInt` units and a scale. No floating point touches a comparison or a total. A JSON number is accepted only when its shortest text is an exact decimal within the safe integer range; `0.1 + 0.2` problems cannot occur because nothing is added as a float. Anything else is *unknown*.
- **The quantity of a request** is the action's first slot of type `amount`, or the field the rule set's `amount` binding names; it may be a decimal or an object with a value and a currency. `amount.currency` is compared as text: no conversion is attempted, and a limit that names a currency cannot be evaluated for a quantity in another one (which denies).
- **Time.** `time.*` fields are the request's `at` in the rule set's `timeZone`, an IANA name, read through `Intl.DateTimeFormat`. A rule set that uses a time field without a `timeZone` is refused at load: there is no default zone, and the server's own zone is never used. `time_between` takes two `HH:MM` and wraps past midnight when the first is later. **`at` must be within 5 minutes of the engine's clock** (`maxClockDriftMs`), so a caller cannot pick the hour a rule is evaluated at.

## Versions

- A rule set is stored under its tenant as a document that is **never changed**: storing a version again with other content is `conflict`; storing the same content again is accepted.
- **`policyVersion` is `<version>@sha-256:<digest of the canonical JSON of the content>`.** This is what a decision carries and what the receipt records, so a receipt names the exact rules that decided, not just a label that could be reused.
- The active version is a pointer (`policy.active/current`), changed by compare-and-set. When a decision loads the active set, its digest is recomputed and compared with the pointer's; a difference (someone edited the stored document) is `unavailable`, and the request is refused.
- **Activation** is a maker–checker change (`policy.rule_set.activate`, decision 0020): one person asks, another approves, then it is applied. The one exception is the first activation in a tenant, `bootstrap`, which one person holding `policy.approve` may do, and only while nothing has ever been active: with no rules every request is already refused, so there is nothing a second person would be protecting.
- **No rule set, an unreadable one, a store that does not answer:** `decide` rejects (`not_found` / `unavailable`). It never returns an allow, and never a decision at all, so there is no policy version to put in a receipt; the gateway records a `precondition` refusal.
