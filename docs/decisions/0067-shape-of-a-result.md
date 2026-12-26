# 0067 — The shape of a result, and the fields of every item

Date: 2026-12-26. Work package: WP11. Changes [0029](0029-executors-connectors-mapping-and-masking.md).

**Decision: `resultSchema` is enforced.**

- It is a small part of JSON Schema with a fixed meaning: `type`, `properties`, `required`, `additionalProperties` (yes or no), `items`, `enum`, `const` and bounds. Any other word is refused when the schema is read, in a pack and in the gateway. A word that nobody checks must not look as if it held.
- It is checked after the mapping and before the masks, because a mask turns a number into a text.
- A result that does not fit is not returned. A read fails as `unavailable`. A write was carried out all the same: its receipt says so, its result is `{ "omitted": "result_not_as_described" }`, and it is not repeated.
- There is no `pattern` and no `$ref`: the time a check takes grows with the value and with nothing else. This is why `ajv` is not used here.

**Decision: a mapping can build each item of a list.** A rule with `from` may have `each`: rules whose pointers start at the item. At most four lists inside one another, 64 rules in one place and 256 in all; a pack may use one level.

- The check that no mapping carries a masked value past its mask looks through `each`.
- An item that is hidden stays hidden. A value that is no list where a list was expected is refused.

**Consequences.** Packs written before keep working: they had no `resultSchema`, and `each` is optional. A system that adds a field to its items no longer sends it to customers, where the mapping names the fields.
