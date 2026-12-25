# 0062 — A tenant's configuration as a signed bundle

Date: 2026-12-25. Work package: WP10.

**Format.** `ameen.tenant-bundle-v1`: a manifest (tenant, time, digest of the content), the content by parts, and a signature over the manifest with the platform's signing key. At most 2 Mi characters.

**Checked in this order**, and nothing of a later step is done before the earlier one holds: shape, names that reach into prototypes, depth; size; format; signature; tenant; digest of the content; the parts. A refusal is recorded with the check that failed. A bundle that is taken is stored, and opened and checked again each time it is used.

**Parts:** hosts, issuers, connectors, bindings, overlays, policies, consent texts, retention, models, channel, agents, exchanges, roles, and the tenant's record.

**What is not in it, and so does not come back:**

- API keys: only their digests exist. Issue new ones.
- Values of secrets: a bundle names where a secret is kept.
- The kill switch, which is a state and no configuration.
- The ledger, conversations, consents people gave, data requests, usage. A new ledger begins (0060). Export the ledger of a tenant separately before it is erased.
- Earlier versions of rule sets and texts that are not in force, and disabled agents.

**Import is a change like any other** (`config.bundle.import`): asked for, approved by a second person, applied once, and only over the configuration it was compared with.

- **It is not a way around another kind.** For every part that would change, the maker needs that part's permission to ask and the checker the permission to approve, and the part's own conditions are asked of each: roles nobody may give, one's own roles, issuers.
- Each part is changed through its own module, with that module's checks and records. Nothing is written to the store from the control plane.
- **All or nothing** cannot be one transaction over all modules. What was in force is sealed as a bundle and kept before the first part changes; the history shows an import that was started and not finished; asking for the same bundle again completes it, and rolling back puts everything as it was before the first try. A part that fails stops the import and the change is `failed`. Right before a part is changed it is read again, and it must still be what it was when the import began. At the end the configuration is read again and compared with the bundle, part by part and item by item; only what was kept on purpose is left out of that. A test cuts an import off at each of its writes and goes both ways from there.
- **Packs and the tenant's record** are the operator's. A bundle made with other packs is refused inside a tenant; other fields of the record stay as they are, and the history says so.

**Roll back** is one step: `/bundle/rollback` asks for the bundle that was in force before the latest import. It is a change with a second person too. Rolling back a rollback restores what it undid. An import that did not come to its end is passed over, together with those before it that did not either: what they left was never in force as a whole.

**Two things do not follow a bundle backwards.** A consent text that was replaced never comes back, because people have agreed to a later one; and a tenant with a rule set is not left without one. Both are reported in the history (`kept`).

**Consequences.** A bundle signed with a key this platform no longer trusts is refused: keep the earlier public keys (`createLocalSigner({ earlier })`), or export again after a change of key. A bundle holds names of staff in its roles and is to be kept like other internal files.
