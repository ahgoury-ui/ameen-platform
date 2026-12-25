# 0033 — Regular expressions that come from packs and tenants

Date: 2026-12-25. Work package: WP07. Rewritten after review round 1.

Routing hints and slot patterns are regular expressions. They run on what a customer writes, in a process that serves other tenants, and a tenant can write some in an overlay. JavaScript's engine backtracks and cannot be interrupted, so one bad pattern could stop everybody.

**The rule is a cost, not a list of bad shapes.** From the pattern alone, `patterns.ts` works out the most steps a backtracking engine can need from one place of a text of 2,000 characters. For every part it keeps two numbers: in how many ways the part can match, and how many steps it takes to try them all.

- One after the other: the ways multiply, and what follows costs its steps again for each way of what came before.
- Alternatives: ways and steps add up, whether or not the branches overlap.
- A repetition: the sum over every number of times it may run. `*`, `+` and `{n,}` count as up to 2,000 times.

So a repetition inside a repetition, overlapping branches that repeat, and repetitions side by side all come out as what they can cost, and need no rule of their own. A pattern is refused above **12,500** steps, and all patterns of a pack with a tenant's overlay together above **200,000**.

Also refused, because the count does not cover them: back references, look-ahead and look-behind, named groups and inline flags. A pattern has at most 200 characters and must compile with the flags `iu`. With `u`, whatever is not written by the rules is a syntax error, so the count and the engine read the same pattern.

**The first version of this decision was wrong.** It counted ways but took an unbounded repetition as one, and claimed that a group that can match in more than one way is never repeated. `(a+){2,60}b` was accepted and took seconds on 28 characters.

**Tested** with the named slow shapes, and with 20,000 patterns grown from a small grammar in which everything overlaps: the costliest 250 that are accepted, and a sample of the rest, run on near-matching texts of up to 2,000 characters within one second each. On the development machine the slowest needed about a tenth of a second.

**What it costs the packs.** Every pattern of the three packs fits. Nine places in the bank's were narrowed (`instal+ment` to `instal{1,2}ment`, `\w+` to `\w{1,15}`, one gap from 15 to 6 characters); their routing sets still go where they should. The bank uses about 147,000 of the 200,000.

**What it does not do.** It bounds the work for a text of 2,000 characters. **The caller must cut the text it matches: WP08.** The action gateway matches `slot.pattern` against arguments of up to 4,096 characters, for which the bound is about four times as high. Policy rules have patterns of their own, which this does not check.
