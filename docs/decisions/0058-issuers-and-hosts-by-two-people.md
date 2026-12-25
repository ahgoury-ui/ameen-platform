# 0058 — Token issuers and host names are changed by two people

Date: 2026-12-25. Work package: WP10. Completes what 0015, 0017 and 0020 left open.

**Context.** Whoever sets an issuer's keys or its role map decides who everybody in the tenant is, and so can be both people of every other approval. Until now such a change was the operator's alone.

**Decision.**

- Three kinds of change are registered with the approvals. None admits break-glass.

| Kind | Asks | Approves |
|---|---|---|
| `identity.issuer.change` | `identity.manage` | `identity.manage` |
| `identity.host.change` | `tenant.manage` | `identity.manage` |
| `identity.host.assign` (the operator's, inside `platform.tenant.identity`) | `platform.tenants.manage` | `platform.tenants.manage` |

- **A change of a host name names the binding it is over** (`replaces`, a digest of the tenant's own note of it, or none): what was approved for one binding is not carried out on a later one of the same name.
- **Neither of the two may hand out what they do not hold.** The role map of an issuer is checked against the maker when it is asked for and against the checker when it is approved.
- **One issuer for each kind of subject at any moment.** The place of a kind is taken with a compare-and-set before the issuer is written, so of two changes at the same moment one gets `conflict` (0015).
- **A tenant shows that a host name is its own** with a TXT record at `_ameen-host.<name>`. The value depends on the tenant and the name, so the record of one tenant proves nothing for another. It is looked up at the moment the change is applied, so it must still stand then. A lookup that fails proves nothing. Names under `reservedHosts` and the console's host cannot be had.
- **The name of an issuer has no proof.** An issuer's name is a text in a token, and many identity providers let nobody publish anything under it. A tenant could therefore register a name that another tenant wants. It gains no access by that, since the keys are its own and tokens count only at its own hosts, but the other tenant is kept out. The operator takes the name away with `platform.tenant.identity`.
- **A tenant nobody can sign in to yet** gets its first issuer and host from two of the operator's people. Their permission is asked at the platform and the change is made inside the tenant, with its record in both ledgers.
- `issuers.put` and `hosts.bind` by one operator stay in the package for setting up in code, as the demo does. No endpoint leads to them.

**Consequences.** A tenant with one administrator cannot change its sign-in by itself. That is intended; its operator can. DNS answers are not signed: whoever controls the resolver of the server can prove any name.
