# 0038 — How a tenant is bound to a pack, and what an upgrade does

Date: 2026-12-25. Work package: WP07.

> Since WP10: versions can be pinned per tenant and overlays are tried on every loaded version. See decision 0061 and the [packs guide](../guides/packs.md).

- A tenant has the packs in `Tenant.packIds`. The registry is asked in the tenant's flow and takes the list from the tenant's context.
- **One version of a pack is loaded in a deployment**: the one in the release. The kernel's tenant record holds ids and no versions, and two versions would need two versions of the hook code in one process.
- **An upgrade is a release.** Afterwards each tenant's overlay is checked over the new version. If it fits, it holds. If not, that tenant's packs refuse with a governed error until it approves an overlay that fits; other tenants are not affected.
- Two packs of one tenant that define the same action or agent refuse. From several packs the lowest ceiling counts, the longest term for `ledger`, `consent` and `requests`, and the shortest for everything else.
- A pack that a tenant names and that is not loaded refuses all its packs, not only that one.
- Every action served carries the pack's version, and the start of the overlay's digest when the overlay changed it, so a receipt says which definition ran.

Open for WP10: pinning a version for each tenant, checking all overlays against a new release *before* it is rolled out, and an operator's way to see which tenants would refuse.
