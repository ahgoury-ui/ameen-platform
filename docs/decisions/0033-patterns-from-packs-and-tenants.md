# 0033 — Regular expressions that come from packs and tenants

Date: 2026-12-26. Work package: WP07. Rewritten after review rounds 1 to 3.

Routing hints and slot patterns are regular expressions. They run on what a customer writes, in a process that serves other tenants, and a tenant can write some in an overlay. JavaScript's engine backtracks and cannot be interrupted, so slow patterns stop everybody.

## The rule

**Every pattern has a cost: a bound on the time it can need for one message of 2,000 characters**, in nanoseconds of the development machine. `pattern-cost.ts` works it out from the pattern alone, without running it.

| Limit | |
|---|---|
| One pattern | 5 ms |
| One overlay, its different patterns together | 6 ms |
| The packs of one tenant as shipped, together | 160 ms |
| Packs of one tenant | 4 |
| So, for one tenant and one message, at most | 184 ms |

A tenant writes its own patterns, and the operator reviews and signs a pack; hence the small share for an overlay. Its limit does not depend on what else the tenant has, so an approved overlay cannot make the packs refuse later. A pack over the limit does not load. A tenant whose packs are over it together gets `unavailable`.

**The target is a quarter of a second for the worst set that is accepted**, about six times what the bank pack needs for its first message. It is time in which the process does nothing else. At normal speed the worst set found stays well within it. In the slower phases of the development machine it was up to 0.35 s.

## How the cost is worked out

- **Over all starts.** The engine tries a pattern from every place of the text, so everything is counted for 2,001 starts, or for one after `^`.
- **Every way.** What follows a part is tried again for each way the part can match. Alternatives add up; a repetition adds up every number of times.
- **A word begins only so often.** `card` stands at most at every fourth place, so what follows it is tried a quarter as often. How far apart two matches must be comes from the characters themselves. For alternatives it is the closest any two of them can stand.
- **The end that always matches** is not tried again. In `(\d{1,9})( ?aed)?` the last group cannot fail.
- **By the character.** 4 ns for a letter in a word, 7 in a repetition, 16 for `.` and negated classes, 48 for a long class, 80 for `\p{…}`. A class is weighed by what it reaches over, not by how it is written. It is long when it covers more than 256 characters outside ASCII, names more than five of them one by one, or touches U+0180 to U+02AF, where the capitals are scattered. One that touches half characters (surrogates) counts as 16. So `[\0-\u{10FFFF}]` is dearer than `.`, and `[\u0600-\u06FF]` is not.
- **An Arabic pattern** is counted in the form it is run in ([0096](0096-arabic-is-brought-into-one-spelling-once.md)), or as it is written where that is dearer.
- **Making it ready** counts as well, because the first message pays for it: 0.9 ms for each `\p{…}`, 0.1 ms for a long class, and more when several stand in one pattern.

The work for this depends on the length of the pattern and not on the numbers in it. A number above 1,000 in a repetition is refused.

**Two `\p{…}` classes at most**, counted as the engine writes them out: `\p{L}{1,40}` is two, `\p{L}{2,40}` three. `\p{L}{3}` followed by four letters took 20 to 30 ms to make ready, eight in a row three seconds, before any text was matched.

Also refused: back references, look-ahead and look-behind, named groups and inline flags. A pattern has at most 200 characters and must compile with the flags `iu`.

## What is refused, and what to write instead

| Refused | Instead |
|---|---|
| Two wide repetitions side by side: `.{0,20}.{0,20}x`, `\p{L}{0,8}\p{L}{0,8}x`. The widest that pass are 9 characters each for `.` and 13 for one letter | One repetition, or a word between them |
| A repetition without an end, tried from every place: `\d+`, `\w+@`, `.*x` | `\d{1,9}`, or begin with `^`: `^\d+$` |
| A long repetition at the beginning: `.{0,200}x` | Begin with a word: `how much .{0,40}rate` |
| A repetition in a repetition: `(a+)+`, `(\w+ ?){30}` | `[\w ]{1,60}` |
| Three `\p{…}` classes | One class, after `^` or a word: `\bto ([\p{L} ]{1,40})$`. `[^\d\s]` can stand for one of them |

## Measured

On the development machine, a pattern made ready anew and run on 2,000 characters in 18 scripts and shapes. The machine changes between two speeds, the slower about half; the numbers vary with it, and those below are the highest of several runs.

| | Worst seen | On |
|---|---|---|
| One pattern: `.{0,65}x`, cost 2.7 ms | 5.7 ms | Latin letters with unusual capitals |
| One overlay, full: 8 of `.{20}x` | 11 ms | Turkish capital |
| Packs and overlays, full: 246 of `.{20}x` | 176 ms, and 349 ms at the slower speed | Arabic, Turkish capital |
| The same for classes of nearly everything: 88 of `[\0-\u{10FFFF}]{20}x` | 114 ms | Latin letters with unusual capitals |
| Judging one pattern | 0.5 ms | |
| Reading and applying the largest overlays tried | 0.1 s | |

| Pack | Different patterns | Cost | First message | Later |
|---|---|---|---|---|
| `bank` | 584 | 140 of 160 ms | 36 ms | 4 ms |
| `generic` | 126 | 9 | 4 ms | 1 ms |
| `hospitality` | 285 | 30 | 9 ms | 1 ms |

The cost of a pack is far above what it needs, since no text is the worst for all its patterns. `bank` and `hospitality` do not fit one tenant together.

**Tested.** A plain backtracking matcher in the tests counts its steps on patterns grown from a grammar and on texts made of the pattern's own words: never more than the cost, and up to 0.94 of it. Beyond the suite, 105,000 such patterns were tried without one above it. The engine is timed on the costliest patterns and on sets that fill each budget, with a margin of three and a correction for the speed of the machine.

## What the runtime must keep (WP08)

The numbers hold only when whoever matches

1. cuts the text to `PATTERN_TEXT_CHARS` (2,000) characters first;
2. uses the flags `iu` and no others, and one `test` or `exec` for a text (no `g`, no `matchAll`, no `replace`);
3. runs each different pattern once for a message, wherever it stands, and keeps the answer: the budgets count a pattern once;
4. matches one text for a message, and not each of its lines, translations or earlier turns;
5. keeps the compiled patterns, so that only the first message pays for them.

It should also let other work run between two groups of patterns.

## What this does not cover

- The action gateway tests `slot.pattern` with the flag `u` on arguments of up to 4,096 characters: one pattern for an argument, for which the bound is about twice as high.
- Patterns in the tables of a pack's hooks are judged one by one. They run on arguments, not on messages, and are in no budget.
- Policy rules have patterns of their own, which this does not check.
- The costs were measured on V8 of Node 24. Measure again on another version.

## What was wrong before

The first version counted ways and took an unbounded repetition as one. The second counted steps from one place of the text, for characters that all cost the same: `\p{L}{0,77}\p{L}{0,77}\p{Lu}` was accepted and took 1.4 s on Chinese text, and an overlay with 15 such patterns 22 s. Its own work grew with the numbers in the pattern, so refusing one could take seconds.

**What the packs changed for it.** Gaps `.{0,40}` became `.{0,25}` in `bank` and `hospitality`; an amount before a gap is one digit and the gap (`pay \d.{0,25} to`); a name begins with `[^\d\s]`. All routing cases still go where they should. A sentence with more than 25 characters between the two words is no longer found by that pattern.
