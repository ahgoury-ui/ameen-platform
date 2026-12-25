# 0060 — What the operator's people do in pairs

Date: 2026-12-25. Work package: WP10.

**Context.** Erasing a tenant, bringing one back, deciding who its staff are and accepting a damaged ledger cannot be undone or undo everything else. The tenant's own ledger is no place for these decisions: it is gone, not there yet, or refuses records.

**Decision.** Four kinds of change are asked for, approved and recorded at the platform (0052), each by two different people with `platform.tenants.manage`, which only `platform:owner` has:

| Kind | Conditions |
|---|---|
| `platform.tenant.identity` | wraps one change of an issuer or a host name (0058) |
| `platform.tenant.erase` | the tenant is suspended, has been so for 15 minutes, and was not changed since the change was asked for |
| `platform.tenant.restore` | a bundle signed by this platform for this id, and an empty place: no tenant with the id, or one that is still `provisioning` |
| `platform.ledger.recover` | the damage is exactly the one that was looked at (0059) |

- **Each of the four names the very tenant it was asked for**, by the time that tenant was made, and a restore names the empty place it was asked for: the record that is there and the last erasure. It is looked at again when the change is applied. An id alone would let an approval that was never used fall on a later tenant with the same id.
- **Erasure** closes the tenant first: it is marked `deleted` before anything is removed, and nobody can put it back. The 15 minutes are longer than any turn or job lives, so no work writes after the erasure (0056). Interrupted, it is asked for again and goes on. It is written into the note below only after the mark `deleted` has won.
- **The ledger after an erasure.** Nodes remember the end of each ledger (0014), so a new tenant with the same id would look like one whose ledger was cut. Who decided on the erasure is remembered at the platform, and the ledger of a later tenant with the id begins with a signed record that says so (`ledger.begin`). A running node accepts a ledger that begins again only with that record. The note is given to the tenant made next, before it exists, and is used up when its ledger has begun: a ledger that is found empty at any other time is damaged. **Accepted limit:** the beginning and the checkpoint that remembers it are two writes. If a node stops between them, and somebody with write access to the database empties the ledger before the operator tries again, the ledger is begun a second time and the emptying does not show. That person could remove the checkpoint as well; an anchor outside the database (0014) is what catches them.
- **A restore ends in `suspended`.** Everything is in place and nothing is served; putting the tenant into service is a step of its own.
- **A new tenant begins in `provisioning`** for the same reason.
- **One person may** create a tenant, change its record, suspend it, and export its bundle. Each is on the platform's ledger. A tenant is not given packs that the registry could not serve together, nor a version that its overlays do not fit. Its state goes from `provisioning` to `active` or `suspended` and between these two.

**Not covered.** The platform's own ledger cannot be recovered this way, because the approval would have to be written into it: restore it from a backup. A bundle that is uploaded for a restore is kept at the platform only while a change may still need it: until the change is applied, rejected or expired, at most 14 days, and never beyond an erasure. What does stay is listed in the [guide](../guides/control-plane.md#erase-and-restore-a-tenant).
