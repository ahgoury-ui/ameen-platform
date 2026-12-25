# 0009 — Store: behaviour the port leaves open

Date: 2026-12-24. Work package: WP02.

> Since WP10: what a tenant holds can be listed and erased. See decision 0056.

The kernel port does not say what follows. The conformance suite now fixes it for every adapter.

- **Expired entries are absent** for every method, and are deleted by the next read or write of their key or by a sweep (every minute by default, in batches): a write starts again at version 1 and `ifVersion: 0` succeeds. `set` without `ttlMs` removes an expiry; `increment` keeps the one the counter was created with.
- **`increment` on something that is not a number** is `conflict`.
- **`delete` with `ifVersion`** on a missing item is `conflict`, without it `false`.
- **An empty `append`** is `validation_failed`.
- **A lease that ran out is over** even if nobody took the job yet: completing it is `conflict`. The job then shows as `queued`, or as `failed` when its attempts are used up, whether or not a worker has come by to record that.
- **Order of jobs** is by the time they became available, which for a redelivered job is the end of its lease and is never earlier than the moment of enqueueing. A job that crashes its worker therefore cannot keep others waiting, and neither can a tenant that sends old dates.
- **A failed or finished job** no longer holds its dedupe key.
- **A retry changes `runAt`** to the time asked for.
- **Vectors** are compared by direction only, so they are scaled to unit length when stored. A vector of zeros has no direction and is refused.
- **Times** given by callers must carry `Z` or `±hh:mm`. Without a zone they would mean something else on every node.
- **Closing** lets accepted calls finish and refuses later ones with `unavailable`. Subscriptions and watches end without a last call to their listener: whoever closes the store knows.
- **Order of vector matches** is exact and equal on all adapters, ties by id.
- **Blobs** live in the database, up to 16 MiB. File system and object storage adapters are separate ports later (architecture, section 7).

## Left open

The port offers no way to do these, so nothing does. Each must be settled by the work package named, which may need to extend the kernel port:

- **Removing finished jobs: WP03** (retention and erasure). They are kept and accumulate. *Settled in WP03: `JobQueue.purge`, decision 0012.*
- **Listing what a tenant has, and erasing a tenant as a platform operation: before WP10 and WP16.** Namespaces, collections, streams, queues and vectors cannot be enumerated, so an exit export and an erasure must know them in advance.
- **Reading why a job failed: later.** The text given to `fail` is stored in the database, but `Job` has no field for it.
- **An error code for "too large": later.** It is `validation_failed` like any other bad argument.
- **`events.read` without a limit** returns the whole stream, because the port says so. Callers must always pass `limit`.
