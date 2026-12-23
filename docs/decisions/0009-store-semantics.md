# 0009 — Store: behaviour the port leaves open

Date: 2026-12-24. Work package: WP02.

The kernel port does not say what follows. The conformance suite now fixes it for every adapter.

- **Expired entries are absent** for every method: a write starts again at version 1 and `ifVersion: 0` succeeds. `set` without `ttlMs` removes an expiry; `increment` keeps the one the counter was created with.
- **`increment` on something that is not a number** is `conflict`.
- **`delete` with `ifVersion`** on a missing item is `conflict`, without it `false`.
- **An empty `append`** is `validation_failed`.
- **A lease that ran out is over** even if nobody took the job yet: completing it is `conflict`. The job then shows as `queued`, or as `failed` when its attempts are used up, whether or not a worker has come by to record that.
- **Order of jobs** is by the time they became available, which for a redelivered job is the end of its lease and is never earlier than the moment of enqueueing. A job that crashes its worker therefore cannot keep others waiting, and neither can a tenant that sends old dates.
- **A failed or finished job** no longer holds its dedupe key.
- **A retry changes `runAt`** to the time asked for.
- **Vectors** are compared by direction only, so they are scaled to unit length when stored. A vector of zeros has no direction and is refused.
- **Blobs** live in the database, up to 16 MiB. File system and object storage adapters are separate ports later (architecture, section 7).

## Left open

The port offers no way to do these, so nothing does:

- **Removing finished jobs and expired entries.** They are hidden or kept, not deleted, and accumulate. Retention (WP03) needs a method for it.
- **Listing what a tenant has.** Namespaces, collections, streams, queues and vectors cannot be enumerated, so an exit export (WP10) must know them in advance or the port must grow.
- **Erasing a tenant** (WP16).
- **Reading why a job failed.** The text given to `fail` is stored in the database, but `Job` has no field for it.
