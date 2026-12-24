# 0018 — Policy rules: schema, evaluation, precedence and versions

Date: 2026-12-24. Work package: WP04.

## A rule set is data

A rule set is one JSON document: `schema: 1`, a `version`, `rules`, optional `limits`, `timeZone`, `defaultEffect` and a quantity binding. A rule is `{ id, when, effect }` with `effect` one of `allow`, `deny`, `confirm`, `step_up`, `escalate`.

- **No code.** There is no `eval`, no `Function`, no expression language and no template. `when` is a tree of `all`, `any`, `not` and comparisons `{ field, op, value }`.
- **A fixed operator set:** `eq`, `neq`, `in`, `not_in`, `gt`, `gte`, `lt`, `lte`, `between`, `exists`, `starts_with`, `ends_with`, `contains`, `time_between`. A rule set cannot add one. **There is no regular-expression operator**: an author-supplied pattern is a way to stall the evaluator, and prefix, suffix and membership cover the cases the reference system used patterns for.
- **A fixed field table:** `customer.id`, `customer.authLevel`, `channel.kind`, `channel.address`, `actor.*`, `action.id|version|access|riskTier|dataClassification|idempotent`, `strategy.level`, `session.id`, `time.hour|minute|dayOfWeek|date|clock`, `amount.value`, `amount.currency`, and the open paths `args.<path>` and `context.<path>`. Each fixed field has a type, and the loader refuses an operator or a value that does not fit it (`gt` on a text, a risk tier that does not exist, a level that is not a level). Ordered kinds (auth level, risk tier, autonomy level) compare by their order in the kernel.
- **Validated whole, strictly, twice:** when stored and again when loaded for a decision. Unknown members are refused anywhere, so a misspelt `effect` or `when` is an error and not an ignored key. Bounds: 500 rules, 100 limits, conditions 8 deep, 64 children per node, 5000 nodes per set, 20 000 listed values and 262 144 characters of canonical JSON per set (see "Changes after review round 1").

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

## Changes after review round 1

### A fact of the wrong type is unknown, for every operator

The text above said so; the code did it for the ordering operators and not for equality. `deny when args.x eq true` was *false* for a fact `"true"` or `1`, so a broad allow beside it allowed; `allow when args.x neq true` was *true* for `"true"`. Now, for `eq`, `neq`, `in`, `not_in` and `contains` as for the others, **the operand decides the type the fact must have, and a fact of another type is unknown in both polarities** (a restricting rule applies, an allow rule does not; `not` of unknown is unknown):

| The operand is | The fact must be | Otherwise |
|---|---|---|
| `true` / `false` | a boolean | unknown |
| a number, or a text in decimal form | a number, or a text in decimal form; compared as exact decimals | unknown |
| any other text | a text; compared character by character | unknown |
| (fixed text fields such as `customer.id`, `action.id`) | compared as text whatever the operand looks like | |

- **Numeric text has one form:** an optional minus, digits, optionally a point and digits (`-12`, `100`, `100.50`), within 30 integer and 12 fraction digits. `"5 "`, `"1e3"`, `"+5"`, `"0x10"`, `".5"`, `"1,000"` are not numbers. Against a numeric operand they are **unknown, never silently unequal**.
- Two texts that are both in decimal form compare by value: `"100"` equals `"100.0"`. An operand that is to be compared as text must not look like a number, or must sit on a fixed text field.
- For `in` and `not_in` the fact must fit every listed value's type; a list of mixed types makes any fact unknown for the values it does not fit, and one unknown makes the result unknown unless a listed value matched. For `contains` on a list, an element that is an object or of another type than the operand makes the result unknown unless an element matched.
- A list, an object or `null` as a fact is unknown for `eq`, `neq`, `in`, `not_in`.
- Two rows of the round-0 table pinned the old behaviour and were corrected on the review's order: "eq text that is not a number against a number" is now unknown (was false), and two texts in decimal form now compare by value (`"100"` eq `"100.0"` was false). `packages/policy/tests/rules-types.test.ts` holds every operator against every wrong type under both effects.

### One decision stays small

In review a rule set inside the load bounds took about 0.7 s per decision (78 rules of 63 `in` conditions over 256 values each), and 3.7 s when a 1000-element list was sent to `contains`; evaluation is synchronous, so that is time nothing else on the node runs. Bounds now:

- **Rule set:** at most 20 000 listed values over all `in`, `not_in` and `between` operands, and at most 262 144 characters of canonical JSON. A set beyond either is refused when stored and when loaded. The review's rule set (1.2 million listed values) is refused.
- **Request:** a list in a fact longer than 64 elements and a text longer than 4096 characters are not searched or compared, by any operator except `exists`: the comparison is unknown (which restricts). (Until review round 2 this held for `contains`, `starts_with` and `ends_with` only; `neq "b"` against 100 000 characters was true.)
- **A work budget per decision:** 100 000 compared values. A decision that would need more stops, and the engine answers `unavailable` (a refusal); nothing is half-evaluated into an allow.
- **Measured** on the build machine (Node 24, one run of 21, median): 19 968 listed values against a number 16 ms; 4500 `contains` conditions against a fact list of 22 texts (99 000 values, just inside the budget) 10 ms, against 22 decimals 78 ms; a fact list of 64 stopped by the budget after 6 ms; a 1000-element list not searched, 4 ms. So the worst allowed decision found is under 0.1 s here; these are measurements of one machine, not a guarantee.
