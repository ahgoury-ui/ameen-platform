# 0034 — Tenant overlays: add or tighten, by two people

Date: 2026-12-25. Work package: WP07.

An overlay is one tenant's JSON document over one pack. The pack's files are never changed.

- **It can add:** actions (named `custom.…`, which the loader refuses in a pack), routing rules, patterns, masks, personal fields, disclosures.
- **A mask it adds** need not be known to the pack's connection templates, which a tenant cannot change. The gateway applies it to the answer of the system and to the mapped result.
- **It can make stricter:** ceilings, lowest strategy level, risk tier, confirmation, time limits, bounds, values and patterns of slots, retention. It can disable actions.
- **It cannot loosen.** Most loosening cannot be written in the format. The rest is compared with the pack and refused.
- **Time limits** are compared with the pack's, and where the pack names none with the gateway's `defaultTimeoutMs`, which the server passes. When it is not passed, an overlay cannot set a time for such an action.
- **Size and patterns** are limited before anything is compared: 10,000 values, 250,000 characters, and 6 ms of pattern time (decision 0033).
- **It cannot reword.** The title and the description of a pack's action and the questions of its slots stay as they are: a customer who confirms and a model that chooses go by them. Its own `custom.…` actions say what it wants.
- **Retention** can only be set for the kinds of record the pack has a term for. Records of what was done (`ledger`, `consent`, `requests`) may be kept longer only; the others shorter only.
- Rules a pack marks `locked` come first; a tenant's rules come next, then the other rules of the pack.
- An added action has no binding. The tenant binds it through the action gateway, where a second person approves the binding (decision 0028).
- **The result is checked as a whole**, with the rules a pack is checked with.
- **Two people.** `propose` stores the overlay under its digest and changes nothing. The change kind `pack.overlay.activate` goes through the approvals of the policy module; it names the digest and what it replaces, and is refused if something else took effect in between. No break-glass: a disabled action is not an emergency tool.
- Overlays are read from tenant-scoped storage each time and compared with their digest. What is stored and is not what was approved refuses with `integrity_failed`.
- **An overlay that no longer fits its pack makes the tenant's packs refuse.** Dropping it would quietly remove what the tenant had tightened.

Consequence: a tenant that wants something looser than its pack needs another pack, signed by the operator.
