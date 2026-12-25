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

- **Erasure** closes the tenant first: it is marked `deleted` before anything is removed, and nobody can put it back. The 15 minutes are longer than any turn or job lives, so no work writes after the erasure (0056). Interrupted, it is asked for again and goes on.
- **The ledger after an erasure.** Nodes remember the end of each ledger (0014), so a new tenant with the same id would look like one whose ledger was cut. Who decided on the erasure is remembered at the platform, and the ledger of a later tenant with the id begins with a signed record that says so (`ledger.begin`). A running node accepts a ledger that begins again only with that record.
- **A restore ends in `suspended`.** Everything is in place and nothing is served; putting the tenant into service is a step of its own.
- **A new tenant begins in `provisioning`** for the same reason.
- **One person may** create a tenant, change its record, suspend it, and export its bundle. Each is on the platform's ledger. A tenant is not moved to a version of a pack that its overlays do not fit.

**Not covered.** The platform's own ledger cannot be recovered this way, because the approval would have to be written into it: restore it from a backup. Bundles of erased tenants are kept at the platform until someone removes them from the store; they hold configuration and the names of staff, and no customer data.
