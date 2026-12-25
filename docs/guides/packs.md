# Packs

A pack is what an industry adds to the engine: agents, actions, routing, rules, texts, demonstration data and evaluation sets, with a little code where data is not enough. `@ameen/packs` reads packs, verifies their signature, puts tenants' overlays over them and serves the result as the kernel's `PackRegistryPort`. It depends on `@ameen/kernel` only. The packs are in `packs/`: `bank` (`demo-bank`), `generic` (`demo-shop`), `hospitality` (`demo-hotel`). Reasons for the choices: [0032](../decisions/0032-pack-format-and-its-validator.md) to [0038](../decisions/0038-tenants-packs-and-versions.md).

## The files of a pack

| File | Holds |
|---|---|
| `pack.json` | Format (2), id, version, names, locales, autonomy ceiling, disclosures, retention in days, rulebook, declared components, data classes, fields that must be masked, evaluation sets |
| `agents/<id>.json` | One agent: ceiling, routing patterns, sub-agents and the actions each offers |
| `actions/<name>.json` | Actions: the kernel's `ActionDef` without its version, and the parts below |
| `fixtures/<name>.json` | Demonstration answers by action; `cases` give another answer for given arguments |
| `routing.json` | Rules that come before scoring, in order |
| `rules.json` | A rule set for the policy module, to start a tenant from |
| `workflows/<id>.json` | Steps: `collect`, `action`, `say`, `handoff`, `end` |
| `connections/<id>.json` | Templates of operations and mappings, for a tenant that connects its own system |
| `data/<name>.json` | Tables for the pack's hooks |
| `evals/<id>.jsonl` | Evaluation cases, one a line |
| `hooks/`, `tests/` | TypeScript |
| `README.md`, `signature.json` | |

Every object is closed: an unknown key or file is refused. The exact form of each file is in `packages/packs/src/format.ts`.

### Parts of an action that only packs have

| Part | Meaning |
|---|---|
| `binding` | What the action runs on when the tenant has bound nothing: `{ "kind": "fixture" }`, or `{ "kind": "pack", "ref": "<hook>" }`. **For a write it must say `"approval": { "state": "approved" }`**, or the pack does not load |
| `routing` | Patterns and a weight |
| `slotHints` | For each slot: patterns that find its value in a text, and where choices to offer come from |
| `ui` | The component that shows the result, and its version. It must be among the pack's `components` |
| `personalFields` | Fields that identify a person and are hidden from a model, beside those known by name (`fullName`, `phone`, …) |
| `plainFields` | Fields that look personal and are not, such as `name` in a catalogue |

**Whose data it is.** An action whose `dataClassification` is not `public` needs a slot with `"bind": "customer.id"`. The gateway fills it; nobody else can.

**Masks.** Give every card number, account number and the like a mask in `resultMasking`. Name such fields in the pack's `maskedFields`: a pack whose demonstration data shows one without a mask does not load, and neither does one with a mask that matches nothing.

### Routing

Rules first, in order: a rule holds when every pattern in `all` matches and none in `none`. Then scoring: for agents, sub-agents and actions, the number of matching patterns times the weight. The runtime that does this is WP08. Text to match should be cut to about 2,000 characters; see [0033](../decisions/0033-patterns-from-packs-and-tenants.md) for what a pattern may hold.

### Hooks

`packs/<id>/hooks/index.ts` exports `{ pack, version, create(tables) }`, and `packs/hooks.ts` names it. A hook gets the arguments and returns the result. It has no network, no clock and no environment. A pack cannot name code that is not registered there.

## Changing and signing a pack

```
npm run packs:sign                       # signs what changed, with the development key
npm run packs:sign -- --key release.json bank
npm run evals                            # loads every pack and reads its evaluation sets; runs none
```

Raise `version` in `pack.json` when a released pack changes, and in `hooks/index.ts` with it. The signature covers every file except itself, tests included.

### Keys

| | |
|---|---|
| Private key file | `{ "keys": [{ "alg": "ed25519", "kid": "…", "pkcs8": "…" }, { "alg": "ml-dsa-65", … }] }`. Keep it out of the repository |
| `PACKS_TRUSTED_KEYS` | Path of the file of public keys a deployment trusts: `[{ "alg", "kid", "spki" }, …]` |
| Development key | `tools/pack-development-key.json`. **Its private half is public.** The loader refuses it unless it is told to accept development keys, which a production deployment must not do |

To replace a key: trust the old and the new one, sign again with the new one, release, then stop trusting the old one.

## Wiring (in `server` only)

```ts
const loader = createPackLoader({ trust: { keys: parseTrustedKeys(text) }, hooks: PACK_HOOKS });
const loaded = await loader.loadAll(config.packs.directory);             // all of them, or an error
const overlays = createOverlays({ storage: store.storage, ledger: trust.ledger, identity, packs: loaded, clock, crypto });
policy.approvals.register(overlays.changeKind);
const packs = createPackRegistry({ packs: loaded, installed: async () => currentTenant().packIds, overlays });
createActionGateway({ …, packs, hooks: packs.hooks, fixtures: packs.fixtures });
```

`loaded[i].signature.notices` says what was not checked, such as an ML-DSA signature on a runtime without it. Record them. The server does not do any of this yet (WP09).

`section(scope, name)` gives the rest of the content, each item with the `pack` it is from: `agents`, `routing`, `tools`, `workflows`, `rulebook`, `rules`, `disclosures`, `components`, `data-classes`, `knowledge`, `connections`, `autonomy`, `retention`, `locales`. The `version` of a section is a digest of its content.

## Tenant overlays

```json
{
  "format": 1, "pack": "generic", "packVersion": "1.0.0",
  "ceiling": "L2",
  "actions": {
    "change": { "orders.track_order": { "confirmation": "always", "addMasks": [{ "path": "/courier", "strategy": "redact" }] } },
    "disable": ["orders.reschedule_booking"]
  }
}
```

An overlay adds (`custom.…` actions, routing rules, patterns, masks, disclosures) or makes stricter. Whatever would loosen the pack is refused; the list is in [0034](../decisions/0034-tenant-overlays.md).

1. `overlays.propose(scope, overlay, by)` checks it over the pack, stores it and returns the `payload` of a change.
2. `policy.approvals.submit(scope, { kind: 'pack.overlay.activate', payload, … })`.
3. A second person decides, and the change is applied.

To go back to the pack as shipped, propose an overlay that says nothing. After an upgrade, an overlay that no longer fits makes that tenant's packs refuse until it approves another one.

## When something is refused

| Code | Why |
|---|---|
| `signature_invalid` | No signature, a changed, added or missing file, an unknown key, a development key, no trusted key |
| `algorithm_not_allowed` | A trusted key or a signature of an algorithm that is not allowed |
| `validation_failed` | The pack or the overlay is not valid. The message lists the places |
| `integrity_failed` | A stored overlay is not the one that was approved |
| `unavailable` | A tenant names a pack that is not loaded, or its overlay does not fit |

## Evaluation sets

| Kind | A case |
|---|---|
| `routing` | `query`, and `expect` or `reject`: `agent`, `subAgent`, `action` |
| `grounding` | `query`, `expect`, and what the answer must hold: `contains`, `excludes`, `components`, `confirmation`, `grounded` |
| `slot_fill` | `turns`: what the customer says or fills in, and what is asked next |
| `multi_intent` | `query` and the `steps` it must lead to |

`optional: true` leaves a case out of the threshold. No runner exists yet, so no result is reported.

## The bank pack's content on Sharia

It is demonstration content. No scholar has reviewed it, it states no ruling, and every answer says so. Questions that are personal, new or not in the table are referred to a specialist. A bank replaces the texts with ones its own board approved. The Arabic texts of all packs were not reviewed by a native speaker.
