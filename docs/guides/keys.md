# Keys and sealed data

What the store keeps is sealed under a key for each tenant. Whoever reads the database, a file of it or a backup, and has no key, reads names of groups, ids, times and ciphertext. Reasons and the whole list of what is sealed and what is not: [0117](../decisions/0117-sealed-at-rest.md).

## What you set

| Variable | What it is |
|---|---|
| `WRAPPING_KEY_REF` | reference to the secret with the wrapping key of the deployment, such as `file:wrapping-key`. **Required when `APP_ENV=production`.** Made by `npm run make:wrapping-key` (in the image: `tools/make-wrapping-key.mjs`) |
| `KEYS_DIR` | directory with the keys of the tenants. Without it: beside the database file for SQLite (`<STORE_PATH>.keys`), in the database for PostgreSQL, in memory for `STORE=memory` |
| `KEYS_UNSEALED` | `refuse` (the default) or `adopt`: see [from no wrapping key to one](#from-no-wrapping-key-to-one) |

Three keys lie over each other. A *data key* per tenant seals the rows; it is kept in the tenant's rows, wrapped. A *wrapping key* per tenant wraps the data keys; it is kept where the table below says, sealed under the *wrapping key of the deployment*, which is the secret you set. Outside production a deployment may run without that secret: the keys of the tenants then lie readable where they are kept, and each start says so (`keys.not_wrapped`).

Where there is a wrapping key, a key of a tenant that is not sealed under it is refused (`integrity_failed`), wherever it lies: whoever can write a row or a file could otherwise hand the platform a key of their own, and read everything that is sealed from then on.

**Whoever loses every key of `WRAPPING_KEY_REF`, or the directory of `KEYS_DIR`, loses what the tenants stored.** Neither is in a backup the platform makes. Keep a copy of the secret where the backups of the database are not.

## Where the keys of the tenants are, and what that means

| Place | For | An erased tenant in a backup of the database from before |
|---|---|---|
| a directory (`KEYS_DIR`, or beside the SQLite file) | one machine, or nodes that share the directory | **cannot be read**: its key file is gone, and the backup holds only the wrapped data key. This holds as long as no older copy of the directory is put back |
| the database (PostgreSQL without `KEYS_DIR`) | any number of nodes that share nothing else. What the Compose recipe and the VM recipe with PostgreSQL do | **can be read again** by whoever has that backup and the secret of `WRAPPING_KEY_REF`: the backup holds the tenant's key, sealed under yours. Erase the tenant again after a restore, and delete backups when the time you promise is over |
| memory (`STORE=memory`) | development and tests | there is no backup |
| a key service outside the platform | bring-your-own-key | cannot be read once that service has destroyed the key. The port for it exists (`KeyServicePort`); an adapter for a particular service does not yet |

Copy the directory of `KEYS_DIR` like a secret: to another place, and **only the newest copy**. An old copy of it is the one thing that makes an erased tenant readable again in an old backup of the database. Put it on another disk than the database and leave it out of what copies the database's files.

## Changing keys

- **The wrapping key of the deployment.** Make a new one and put it in front of the old one in the secret, with a comma between: `w2:…,w1:…`. The first seals; the others still open. Restart the nodes one after the other. Each key of a tenant is sealed again under the first when it is next read. Up to eight entries. **The old entry can go when nothing names it any more**, and not before: a key that could not be sealed again is logged (`keys.not_sealed_again`), and what is still under the old entry is listed by
  - a directory: `grep -L '"kid":"w2"' "$KEYS_DIR"/*.key` (no line: none is left);
  - the database: `SELECT tenant_id, key FROM ameen.kv WHERE namespace = 'store.keys' AND key LIKE 'wrapping.%' AND value NOT LIKE '%"kid":"w2"%'` as the owner of the tables (no row: none is left).

  A tenant nobody asks for is not read, so its key stays under the old entry until somebody does.
- **The data key of a tenant** is replaced by a new one after 90 days, by the node that notices first. What is there stays readable under the earlier key and moves to the new one when it is written again. Nothing is rewritten at once, and nothing stops: a node that meets a row under a key it has not loaded reads the list of keys once more and goes on.
- **The wrapping key of one tenant** gets a new version through the port (`rotate`); each node then wraps that tenant's data keys again within 30 seconds. Nothing in the console asks for it yet, and nothing asks for a new data key before its time.

Two nodes that do any of this at the same moment end with one list of keys: one write wins and the other reads it. A node that stops half-way leaves the list as it was.

### From no wrapping key to one

A deployment that ran without `WRAPPING_KEY_REF` kept the keys of its tenants as they are. Once you set one, those keys are refused, and with them every tenant. To take them over, start with `KEYS_UNSEALED=adopt` as well: each such key is sealed when its tenant is next read, and each start says `keys.unsealed_adopted`. While that is set, the platform takes any unsealed key it finds, also one somebody planted: look first at who could write there, serve every tenant once, check with the two commands above that none is left (no file or row without `"sealed"`), and take the setting away.

## The end of a tenant

`POST /platform/tenants/:id/erase` is asked for by one person and approved by another, for a tenant that is suspended ([Control plane](control-plane.md)). The store then, in this order: marks the tenant as being erased, so that nothing more is written for it; destroys its wrapping key; deletes every row by going through what the tenant holds; and forgets the tenant. Keys that lie in the database are rows of the tenant: they are deleted first, under the mark of the erasure, and the erasure does not go on while one is left. If the key cannot be destroyed, the erasure is refused and no other row is deleted. If it stops after the key is gone, what is left cannot be opened, and the same request finishes it.

**A backup from before, restored.** With a key directory, the restore finds the tenant's rows and no key for them. It refuses and names the tenant; `--accept-damage tenant/<id>` (Helm: `restore.acceptDamage`) says that you know. The other tenants come back whole, the erased one comes back closed, and the restore tells you to erase it again, which removes the rows that came back. The same message appears when the key directory is not the one the backup belongs to: then every tenant is named, and the answer is to put the right directory there, not to accept.

**A backup from before, when the tenant was made again since.** A tenant that was erased and made again under the same id, as one whose configuration is put in force again from its bundle is, has a new key. The restore finds the rows of the earlier tenant and a key that does not open them. It names the tenant and says so (`a key of this tenant is there and does not open what the copy holds of it`); the others are not held up by it, and `--accept-damage tenant/<id>` lets the rest through with this tenant closed. **Do not simply erase it again:** an erasure destroys the key that is there, which is the key of the later tenant, and from then on no database and no copy that holds the later tenant can be read. Erase it only when the later tenant is not wanted any more: everything it stored is then lost to the platform. Its [archive](evidence.md#everything-of-a-tenant) cannot be read back in; only its configuration comes back, from a bundle. If you want the later tenant as it was, this backup is the wrong one for it: restore one from after it was made again. A list of keys that is missing or is no list, while the tenant holds sealed rows, is named in the same way (`the list of the keys of this tenant is not there or cannot be read as one`): somebody changed the database or the copy.

Kept as proof, in the platform's own ledger: `platform.tenant.erasing` and `platform.tenant.erased` with who asked, who approved and why. Not kept: anything the tenant stored, its ledger included. Export what must outlive it first: the archive of the tenant ([Evidence](evidence.md#everything-of-a-tenant)) is readable on purpose, and from then on yours to protect.

What an erasure does not reach: backups (table above), what a security system was sent, and logs, which hold no personal data.

## When a key is not there

The call is refused, and nothing is written readable instead: `credential_missing` when the tenant's key is gone, `integrity_failed` when a key does not open what it should or a sealed row was changed or moved, `unavailable` when the key service does not answer. A server whose wrapping key is not the one the keys were sealed under starts, and refuses every tenant. A key service that does not answer within 10 seconds counts as away; everybody who waited for the same key is told at once, and the next call asks again.

## Persons in the ledger

A ledger cannot lose one record, so it names a customer by a digest. The digest is made under a key of the tenant: whoever holds an exported ledger and guesses a customer number cannot check the guess, and once the tenant's key is destroyed nobody can. Records from before this version name a person by a digest anybody can compute from the number and the tenant; they stay as they are, because a ledger is not rewritten, and a request about a person finds both.

## Recipes

Every recipe makes the secret `wrapping-key` and gives it to the servers and to the restore: Compose and the VM recipe by themselves, the Helm chart (also on OpenShift) as `secrets.wrappingKey`, which it refuses to render without, and the three cloud modules as the secret `wrapping-key` of the key store. The migration and the backup do not get it: neither opens a row. A program that runs beside the servers on the same database, such as one of your own that starts the platform for a task, needs the same key, or neither opens what the other wrote.

## Limits

- A node uses unwrapped keys for 30 seconds before it asks again. So long a node may still read after a key was destroyed elsewhere. A tenant made again under the same id within that time is written with its new keys by the node that made it; another node that still holds the earlier keys and writes for it within those 30 seconds writes rows nobody can open: wait a minute before a tenant that was erased is used again.
- Rows that are not sealed are refused for a tenant whose first row was sealed, and read for a tenant that had rows before this version. Whoever can write to the database can therefore still plant a readable row for a tenant of the second kind. For one of the first kind, taking its list of keys away does not help: a tenant that has no list and holds anything sealed is refused altogether (`integrity_failed`) until the list is back, and no new list is begun for it. What is left: whoever can write to the database can take away the list **and every sealed row** of a tenant, let the platform begin anew with planted rows, and put the earlier rows back later; while they are away the tenant has visibly lost everything, and nothing that is kept only in the database can tell that state from a tenant with rows from before. Sealed is what begins exactly as the platform writes it; a sealed row that somebody rewrote to begin otherwise is no longer opened.
- A write that comes late for a tenant that is being erased is refused before a key is asked for. If the erasure begins in the very moment between that check and the key, a key service outside the database (a key directory included) is left with a new key for the erased tenant under which nothing was ever sealed; a tenant made again under the id uses it. Nothing is cleared up there on purpose: a deletion after the fact could meet the key of a tenant made again in between. Keys kept in the database cannot be left over in this way.
- With a key directory or a key service outside, the destruction of a key is a step outside the database and is not tied to the mark of the erasure. Do not make a tenant again under an id while an erasure of that id may still be running or waiting for its key service on any node: its late destruction would take the new key. Keys kept in the database go under the mark of their erasure and cannot be met by one that comes late.
- A write for a tenant that never existed is taken by the store like any other, and leaves a key for that id (with a key directory: a key file). Nothing is sealed under it that anybody asked to keep, and it goes with an erasure of that id.
- A tenant with rows from before this version has them searched once for anything sealed, before its first list of keys is begun: one question for each kind of row, over all it holds. For a very large tenant from before on PostgreSQL that question could meet the limit of 30 seconds for a statement, and the tenant would be refused until it passes. This is by reading the code; it was not tried with such a tenant.
- Key files: a node that stops while it holds the lock of a tenant keeps others from making, sealing again or removing that tenant's files for 30 seconds. The files are synced to the disk before they are used; the entry in the directory is synced where the system lets a directory be opened for that, which Windows does not.
- Readable in the database: names of namespaces, collections, streams and queues, keys and ids (which are digests wherever they would name a person), versions and times, the type of an event, the size, the content type and the digest of the readable bytes of a stored file, the fields the server lists for finding documents (among them the customer's identifier in consent records and in requests about personal data), vectors of the knowledge base with their fields, the record and the host names of each tenant.
- Rows from before this version stay readable until they are written again.
- Somebody who can write rows can put back an older sealed row in the same place.
- The archive of a tenant and a pack of evidence hold readable data and are not sealed for whoever receives them: they are signed, fetched by one person over TLS, and from then on theirs to protect.
- Index entries that lead to a person's data are named by a digest of the customer's identifier that is not keyed.
