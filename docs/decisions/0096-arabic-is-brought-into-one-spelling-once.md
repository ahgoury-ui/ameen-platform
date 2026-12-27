# 0096. Arabic is brought into one spelling once, before the rules

Status: accepted. Work package 13. Adds to 0033 and 0095.

## Context

The Arabic rules of the packs (0095) find what cannot wait for a model. Each pattern dealt with spelling by itself: `[أا]` for the alif, `ة|ه` for the last letter, `(?:^|\s)و?` for the beginning of a word. Two rounds of review found faults of the same kind. Without a boundary `نار` was found in `دينار`; with one, `ونار في الممر` (and there is a fire in the corridor) was missed, and so were `بطاقتي،ضاعت` without a space and `حوّلني` with a mark. A repair of one pattern broke another, and each took time from the budget.

## Decision

1. **The engine prepares the text once**, before any pattern: NFKC, no marks, no tatweel, no characters without a shape, one alif, one final ya, one final ha. This is `arabicFold`, which the engine used elsewhere already. It is in the kernel now (`arabic.ts`), because the packs count what the runtime runs.
2. **A pattern with Arabic letters is brought into the same spelling.** So a pattern written before finds what it found: checked with the 62 Arabic patterns of the last three versions on 673 sentences, 1,024 matches, none lost.
3. **`\b` before an Arabic word is where it begins.** JavaScript knows only Latin words there, so it meant nothing before. It becomes "after anything that is no Arabic letter, with or without one joined `و` or `ف`". Nothing is taken off a word: `وقع` and `فقدت` begin with such a letter themselves and are found as they are. Both readings are tried, and `\bما` finds `ما`, `وما` and `فما`, but not `عندما`.
4. **Values and places are the customer's own.** A pattern that reads a value runs on the text as it was written. Where a word was found is told as a place in that text, because the reach of a "not" is measured there.
5. **The cost counted is that of the form that is run.** The limits of 0033 stay.
6. **The engine's own Arabic words** (`cues.ts`) read the same prepared text. `لا توقّف بطاقتي` and `ولا توقف بطاقتي` were not seen as a no, and a model could name the very change they forbid.

Not chosen: taking `و` and `ف` off every word (breaks `وصل`), a second text without them (twice the length, half of a long message lost), and a marker in the text (every pattern would have to allow for it).

## Consequences

- One spelling makes some words the same that are not: `علي` (on me) and `على` (on). A pattern that depended on the difference must say more.
- After a word there is still no boundary. No pattern of ours needed one.
- The tests say every sentence of the rules in six more ways: joined with `و` and with `ف`, behind a comma without a space, with marks, stretched, and without hamza.
- To make room, three English patterns of the bank were written shorter with the same meaning, and "is … allowed" of an agent and of its action became one pattern. Bank with generic is at 158.1 of 160 ms, before 159.6.
- The engine changed, so models must be examined again.
