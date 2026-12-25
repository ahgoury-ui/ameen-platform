# 0028 — Bindings and connectors: resolution, approval, demonstration data

Date: 2026-12-25. Work package: WP06.

## Resolution

In this order, and the first that exists decides:

1. **The tenant's binding** for the action, when it is in force. One that was revoked refuses with `binding_missing`; nothing takes its place.
2. **The pack's default binding** (`PackRegistryPort.defaultBinding`). It must say `source: pack` or `fixture` and be for this action. For a write it must carry `approval.state: 'approved'`, which is the pack's statement, made under the pack's signature (WP07).
3. **Demonstration data**, only when `tenant.mode === 'demo'` and a fixture source was given.

Only a binding whose **target** is of kind `fixture` needs no approval for a write, because only that ends in demonstration data. A binding that calls itself `source: fixture` and targets a connector or a hook is held to approval like any other, and is refused for a live tenant like any fixture.

A live tenant without a binding is refused with `binding_missing`. The mode is checked where the binding is resolved and again in the fixture executor, so demonstration data answers for no live tenant however a fixture binding was reached.

## What puts a tenant's binding or connector into force

Maker–checker (0020), through two change kinds this package offers and the composition root registers with `policy.approvals.register`: `action.binding.activate` and `action.connector.activate`. Neither allows break-glass.

- `propose` (needs `config.propose`) checks the content, stores it as a draft under its digest and changes nothing. It returns the payload of the change request: `{ id, digest, replaces }`.
- The change's subject is `binding:<action>@<digest>`: the approval is for exactly that content.
- `apply` activates the stored draft, and only if it still has the approved digest and only over the state named in `replaces`, by a conditional write. An older approval cannot replace a newer state.
- What is in force is read with its digest checked; a record that was edited in storage refuses with `integrity_failed`.
- `revoke` needs `config.propose` and one person: it only takes away.
- Each step is written to the ledger before it takes effect: `action.<binding|connector>.proposed`, `.activated`, `.revoked`.
- The `approval` a binding carries in its own content is ignored for a tenant binding: the registry says whether it is in force.

Two people who agree pass, as with every change (0020). A binding that only changes a mapping needs the same approval as one that points a write at another system; no lighter path was built.

## What a binding and a connector may contain

Checked when proposed and again when used: known fields only; at most 64 KiB; secrets as references of an allowed scheme, never values; a connector's location without user, password, query or fragment; mappings and masks that compile. Nothing in either can add to the outbound allow list (0030).

A write needs: a binding in force (above), a connector that is not `readOnly` and whose kind can write, an operation that is declared a write and is reached by a write, and confirmation where the risk is high (0025).
