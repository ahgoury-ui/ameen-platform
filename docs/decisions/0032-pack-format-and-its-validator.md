# 0032 — Pack format 2, and a validator written by hand

Date: 2026-12-25. Work package: WP07.

- **A pack is a directory of JSON files**, small enough to review one by one: manifest, one file per agent, actions and fixtures by agent, routing, rules, workflows, connections, tables, evaluation sets. `format` is 2 and is checked first; another number is refused, not guessed at. A change that an old loader would misread gets a new number.
- **Every object is closed.** An unknown key, an unknown file and a link are refused. A pack that has something the platform does not read would otherwise look as if it did something.
- **Parts the kernel defines keep the kernel's names** (`ActionDef`, `ActionBinding`, `MaskRule`, disclosures), so nothing is translated on the way. What only this format has (routing hints, `slotHints`, `ui`, `personalFields`, `plainFields`) is taken out of the action and served in the section `tools`.
- **What needs a runtime that does not exist yet is data only.** Routing, workflows, slot hints and evaluation sets are described and checked. WP08, WP13 and WP17 run them.
- **References are checked over the whole pack**, and again when a tenant's overlay is put over it. All problems are reported at once, up to a limit.
- **Refused at load, because it would fail or leak later:** a write whose binding does not say `approval.state: 'approved'`; a write reachable below `L3`; a write that calls itself idempotent; a write above the lowest risk that never asks; an action on customer data without a slot bound to `customer.id`; a mask that hides nothing in the demonstration data; a field named in `maskedFields` that comes out unmasked; a field called personal and plain.
- **A write binding that is not approved is refused, not flagged.** The action gateway would refuse every request on it, so the pack would be broken in silence.

**No `ajv`.** It is an allowed dependency, but it is not in this machine's npm cache and the gates run offline, so it could not be installed and tried here. The validator is `schema.ts`: combinators that check a value and give its type, so the types of a loaded pack and its schema cannot drift. The rules that matter most compare parts with each other, and a JSON Schema could not hold those in any case. Consequence: there is no JSON Schema file for an editor to use.
