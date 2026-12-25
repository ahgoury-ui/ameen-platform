# 0033 — Regular expressions that come from packs and tenants

Date: 2026-12-25. Work package: WP07.

Routing hints and slot patterns are regular expressions. They run on what a customer writes, in a process that serves other tenants, and a tenant can write some in an overlay. JavaScript's engine backtracks and cannot be interrupted, so one bad pattern could stop everybody.

- A pattern is at most 200 characters and compiles with the flags `iu`.
- No back references and no look-around.
- At most one unbounded repetition, no bounded one above 100, and no repetition of a group that can match in more than one way.
- The number of ways a pattern can be tried from one place is counted: at most 4,096, or 64 beside an unbounded repetition.
- The refusal says which rule was broken. In the port, `.*` between two words became `.{0,40}`.

This bounds the work for each character of the text; it does not bound the text. **The caller must limit the text it matches: WP08 should take no more than about 2,000 characters.** The limits were chosen by reasoning and tests with hostile texts. They are not a proof.
