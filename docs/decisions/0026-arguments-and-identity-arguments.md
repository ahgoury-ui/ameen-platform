# 0026 — Arguments: checked against slots, identity set by the gateway

Date: 2026-12-25. Work package: WP06. Changes the kernel contract `SlotDef`.

## The check

The model gateway passes tool-call arguments on unchecked (0021). The action gateway checks them before policy sees them.

- An action describes its arguments as **slots** (`ActionDef.slots`), not as JSON Schema. The check is written for slots: about a hundred lines, no dependency. **`ajv` is not used and not installed**; decision 0004 kept it available for this, and it is not needed.
- Arguments are one object of at most 32 KiB. A name that is not a slot is refused. A value is one value of the slot's type: `string` (at most 4096 characters, well formed), `number`, `integer`, `boolean`, `date`, `datetime`, `enum`, `amount` (a decimal text or a number, never negative). A list or an object is of no type. `required`, `pattern`, `minimum` and `maximum` are applied.
- What runs, and what policy is given, is a new object with the declared slots only. The receipt's digest is still of what was received.
- A definition whose slots cannot be read refuses every request for it.

**Known limit.** `pattern` is a regular expression of the pack, run on a text of at most 4096 characters. A pattern written badly, or with intent, can take long. Packs are signed and reviewed (WP07); the gateway does not bound the time of a match.

## Identity arguments

**Kernel change.** `SlotDef` gains `bind?: 'customer.id'`. A slot with it names whose data the action touches.

- The gateway sets the argument from the authenticated customer of the request. It is never taken from a model.
- A request that carries another value is refused at `validation` and recorded. It is not silently corrected: a different id is an attempt, whoever made it, and belongs in the ledger.
- An action with such a slot cannot run for a customer without an id or at level `anonymous`: `precondition`, `unauthenticated`.
- Only the customer's id can be bound. Other identity facts (an account, a booking) are for a pack to check in its action, or for policy.

For WP07: packs mark identity slots with `bind`. For WP08: the runtime need not, and should not, fill such a slot.
