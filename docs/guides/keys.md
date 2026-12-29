# Keys and sealed data

What the store keeps is sealed under a key for each tenant. Whoever reads the database, a file of it or a backup, and has no key, reads names of groups, ids, times and ciphertext. Reasons and the whole list of what is sealed and what is not: [0117](../decisions/0117-sealed-at-rest.md).

## What you set

| Variable | What it is |
|---|---|
| `WRAPPING_KEY_REF` | reference to the secret with the wrapping key of the deployment, such as `file:wrapping-key`. **Required when `APP_ENV=production`.** Made by `npm run make:wrapping-key` (in the image: `tools/make-wrapping-key.mjs`) |
| `KEYS_DIR` | directory with the keys of the tenants. Without it: beside the database file for SQLite (`<STORE_PATH>.keys`), in the database for PostgreSQL, in memory for `STORE=memory` |

Three keys lie over each other. A *data key* per tenant seals the rows; it is kept in the tenant's rows, wrapped. A *wrapping key* per tenant wraps the data keys; it is kept where the table below says, sealed under the *wrapping key of the deployment*, which is the secret you set. Outside production a deployment may run without that secret: the keys of the tenants then lie readable where they are kept, and each start says so (`keys.not_wrapped`).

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

- **The wrapping key of the deployment.** Make a new one and put it in front of the old one in the secret, with a comma between: `w2:…,w1:…`. The first seals; the others still open. Restart the nodes one after the other. Each key of a tenant is sealed again under the first when it is next read; when every tenant has been served once, the old entry can go. Up to eight entries.
- **The data key of a tenant** is replaced by a new one after 90 days, by the node that notices first. What is there stays readable under the earlier key and moves to the new one when it is written again. Nothing is rewritten at once, and nothing stops.
- **The wrapping key of one tenant** gets a new version through the port (`rotate`); each node then wraps that tenant's data keys again within 30 seconds. Nothing in the console asks for it yet, and nothing asks for a new data key before its time.

Two nodes that do any of this at the same moment end with one list of keys: one write wins and the other reads it. A node that stops half-way leaves the list as it was.

## The end of a tenant

`POST /platform/tenants/:id/erase` is asked for by one person and approved by another, for a tenant that is suspended ([Control plane](control-plane.md)). The store then, in this order: marks the tenant as being erased, so that nothing more is written for it; destroys its wrapping key; deletes every row by going through what the tenant holds; and forgets the tenant. If the key cannot be destroyed, the erasure is refused and nothing is deleted. If it stops after the key is gone, what is left cannot be opened, and the same request finishes it.

Kept as proof, in the platform's own ledger: `platform.tenant.erasing` and `platform.tenant.erased` with who asked, who approved and why. Not kept: anything the tenant stored, its ledger included. Export what must outlive it first: the archive of the tenant ([Evidence](evidence.md#everything-of-a-tenant)) is readable on purpose, and from then on yours to protect.

What an erasure does not reach: backups (table above), what a security system was sent, and logs, which hold no personal data.

## When a key is not there

The call is refused, and nothing is written readable instead: `credential_missing` when the tenant's key is gone, `integrity_failed` when a key does not open what it should or a sealed row was changed or moved, `unavailable` when the key service does not answer. A server whose wrapping key is not the one the keys were sealed under starts, and refuses every tenant.

## Persons in the ledger

A ledger cannot lose one record, so it names a customer by a digest. The digest is made under a key of the tenant: whoever holds an exported ledger and guesses a customer number cannot check the guess, and once the tenant's key is destroyed nobody can. Records from before this version name a person by a digest anybody can compute from the number and the tenant; they stay as they are, because a ledger is not rewritten, and a request about a person finds both.

## Recipes

The Compose recipe and the VM recipe make the secret `wrapping-key` and give it to the server and to the restore. **The Helm chart, the OpenShift recipe and the three cloud modules do not yet**: with `APP_ENV=production` the server refuses to start there until you add `WRAPPING_KEY_REF` and its secret by hand, as the signing key is added.

## Limits

- A node uses unwrapped keys for 30 seconds before it asks again. So long a node may still read after a key was destroyed elsewhere. A tenant made again under the same id within that time, on a deployment of several nodes, may get rows nobody can open: wait a minute.
- Readable in the database: names of namespaces, collections, streams and queues, keys and ids (which are digests wherever they would name a person), versions and times, the type of an event, the fields the server lists for finding documents (among them the customer's identifier in consent records and in requests about personal data), vectors of the knowledge base with their fields, the record and the host names of each tenant.
- Rows from before this version stay readable until they are written again.
- Somebody who can write rows can put back an older sealed row in the same place.
- The archive of a tenant and a pack of evidence hold readable data and are not sealed for whoever receives them: they are signed, fetched by one person over TLS, and from then on theirs to protect.
- Index entries that lead to a person's data are named by a digest of the customer's identifier that is not keyed.
