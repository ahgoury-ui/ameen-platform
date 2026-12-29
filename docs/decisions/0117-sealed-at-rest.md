# 0117 — Sealed at rest, and the end of a tenant

Date: 2026-12-29. Work package: WP16, part A. How to use it: the guide [Keys and sealed data](../guides/keys.md).

**Where.** Inside the store, between its front and its backend. The front has checked the scope and every argument and knows the tenant; the backend gets rows whose content is sealed. No module calls anything, so none can forget it, and none can tell: compare-and-set, times to live, counters, lists by prefix, streams that are watched and the limits on sizes are those of the readable value.
- *A wrapper around the storage port* was refused: the checks of the front would have run on ciphertext, so a value the store refuses would have been accepted, and a limit would have moved by a third.
- *Sealing in each module* was refused: one that forgets leaves a gap nobody sees.
- The conformance suite and the test that removes each tenant filter run on the backends as before. The suite runs once more with sealing on.

**Which keys.** Three layers, each named in what it seals, so that an algorithm or a key changes without a migration.
1. A *data key* per tenant and purpose, made by the platform, kept in the tenant's own data (`store.keys`) only wrapped. A key for each group is derived from it, so no key seals more than one group.
2. A *wrapping key* per tenant in the key service, behind the asynchronous port `KeyServicePort` of the kernel: `wrap`, `unwrap`, `current`, `rotate`, `destroy`. The data key never rests anywhere unwrapped.
3. Whatever the key service keeps its own keys under.

Key services: `memory` (the offline default with the memory store: gone with the process, as the data is); `file` (a directory apart from the database, a file per tenant and version, each sealed under the deployment's wrapping key; the default beside a SQLite file); *in the store* (PostgreSQL without `KEYS_DIR`: the tenant's wrapping key among its own rows, sealed under the deployment's wrapping key); and an outside service behind the same port, for which no adapter is written yet. No vendor SDK.
- *Demanding a key directory for PostgreSQL* was tried and taken back: nodes of a cluster and the programs that run beside them share nothing but the database, and every recipe would have needed a shared volume. The price of keys in the store is said below and pinned by a test.
- The deployment's wrapping key (`WRAPPING_KEY_REF`) is a list of up to eight named keys; the first seals, all open. Production refuses to start without it.

**Bound to its place.** What is authenticated with each ciphertext: the format, the algorithm, the key id, the tenant, the kind of thing, the group and the key of the entry (for an event its stream, for a job its queue). A row copied to another tenant, group or key does not open. An older ciphertext put back at the same place does open: the store has no memory of versions outside the row.

**What is sealed** (everything, unless this list says otherwise):

| Thing | Sealed | Readable, and why |
| --- | --- | --- |
| key-value entry | the value, counters too | namespace, key, version, expiry: found, listed by prefix, compared and expired by them |
| document | the whole value | collection, id, version, times; the top-level fields a list in the server names for the collection (`packages/server/src/keys/plan.ts`), because documents are found and ordered by them; among them `subjectId` of consent records and of requests about personal data, which is the customer's identifier. A question by another field is refused |
| event | the data | stream, sequence, type, time |
| job | the payload | queue, id, state, times, the key against doubles |
| blob | the bytes | key, size, digest of the readable bytes, content type, time |
| vector | nothing | the numbers and the fields it is filtered by: nearness is computed by the database. They are made from what staff wrote |
| the tenant's record, the directory | nothing | names of organisations and of hosts, by which a request finds its tenant before any key is known |
| `store.keys` | it is ciphertext | wrapped data keys. Not reachable through the storage port |

**The ledger (left open by 0012).** Its records are sealed like every event, below the chain: hashes and signatures are made over the readable record. The offline check, a pack of evidence and the archive of a tenant read through the store and are unchanged. They hold readable data, because they leave on purpose. *Sealing the archive for a receiver's key* was put off: the receiver's public key would have to be on record before the request, and no place for it exists; the file is signed, fetched by one person for 24 hours, and its transport is TLS.

**Older data stays readable.** A row that is no envelope is returned as it is, and sealed when it is next written. So an attacker who can write rows can put readable rows there; they can already delete them. Nothing is ever *written* readable when sealing is on, and a row that is an envelope and does not open is an error, never an empty answer.

**Rotation.** Data key: a new one is added to the list with compare-and-set and becomes the current one, by age (90 days) or on request; older ones stay for reading; a row moves to the new key when it is written. Wrapping key: the service makes a new version, and each node wraps the data keys again when it next loads them. Two nodes at once: one write wins, the other reads the winner's. A stop half-way leaves either the old list or the new one, both whole.

**The end of a tenant.** The erasure that exists (two people, `platform.tenant.erase`, by enumeration of the store's holdings) now destroys the tenant's wrapping key inside the store's own `erase`, after the tenant is marked and before any row is deleted, so no caller can leave it out; when the key cannot be destroyed the erasure is refused. What is left over if the enumeration stops, and every copy made earlier, cannot be opened. Kept as proof: the entries `platform.tenant.erasing` and `platform.tenant.erased` in the platform's ledger with who asked, who approved and why, and the note `control.erased`.

**Backups, truthfully.** A backup of the database holds sealed rows and wrapped data keys. Whoever has it and the key service's key for that tenant reads it. With keys *in the store* the backup holds that key too, sealed under the deployment's wrapping key: an erased tenant in an earlier backup is readable again by whoever has that backup and that secret, so there the erasure reaches the live database only, and backups end by being deleted. With a key directory: the key directory is kept apart from the database and is not in the same backup; after an erasure a restored backup of the database does not open that tenant, as long as no earlier copy of the key directory is put back. A copy of the key directory is as long-lived as the operator makes it: it should be kept only as the newest. What stays readable in a backup regardless: vectors, the tenant's record and the directory, and rows from before sealing.

**Persons in the ledger** are named by a keyed digest (HMAC under the tenant's key of purpose `persons`). A customer number can no longer be checked against it without the key. The key for it is derived from the first data key of that purpose and does not change when keys are rotated, so a person keeps one name. Older records are found by the earlier digest as well; they are not rewritten. Index entries of modules (`personKey`) are still an unkeyed digest.

**Fail closed.** No key, a wrong key, a key service that does not answer: the call is refused (`credential_missing`, `integrity_failed`, `unavailable`). Nothing is written readable instead. Production does not start without a key service that outlives the process and a wrapping key. Keys are `SecretKey` objects that do not print; errors name no key material.

**Not done in this part.** The Helm chart, the OpenShift recipe and the cloud modules do not set `WRAPPING_KEY_REF`. No adapter for an outside key service. No route by which staff ask for a new key. `subjectId` stays readable in two collections.

**Limits.** A node keeps unwrapped keys for 30 seconds: so long a node may still read after a key was destroyed elsewhere, and a tenant made again under the same id within that time on another node may write rows that nobody can open. Vectors are not sealed. An event is bound to its stream, not to its position; inside the ledger the chain sees a moved record. Older data keys are never removed from the list. A data key that was rotated does not seal what is already there until it is written again.
