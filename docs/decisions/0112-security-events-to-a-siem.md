# 0112 — Security events to a tenant's own SIEM

Date: 2026-12-29. Work package: WP15, part B. How to use it: the guide [Security events](../guides/security-export.md).

**The source is the ledger, and nothing else.** What is worth an event is on record there already, in order, whole and signed. The export reads behind it with a place of its own. So neither a turn nor the ledger ever waits for a receiver, and a process that stops loses nothing. A second queue would have to be kept equal to the ledger.

**At least once.** The place is moved after the receiver has answered with 2xx. A stop in between sends the same events again, with the same `metadata.uid`. Exactly once is not to be had with a receiver that is not ours.
- One worker at a time works for a tenant, by a claim in the store that ends by itself. When one hangs until its claim is over, two may send; the place is written only over the version that was read, so it never goes back.
- The place holds the hash of its record. When the ledger lost its end and two people had it go on, the numbers are used again: the export goes back to the recovery. `metadata.uid` therefore holds a part of the record's hash as well, or a receiver that drops what it has seen would drop what came after the damage. With another hash and no recovery it stops and says that the ledger is damaged.
- What retention took away first is a gap, recorded in the ledger, sent as an event and counted. Retention does not wait for a SIEM, because it is a promise to people.

**The format: OCSF 1.10.0, JSON, one event on each line.** Looked up on 2026-12-29 in the published schema. It belongs to no vendor, has versions, has classes for what we send, and large products read it. CEF and LEEF are lines of text with fields of one vendor each; ECS belongs to one product. The classes: Authentication 3002, Entity Management 3004, Detection Finding 2004. A test holds every kind of event against the published schema, of which the parts that are used lie beside it. No product was tried.

**Closed list, no content.** An entry whose type is not in the list does not leave. Of one that is, there leave a sentence that is always the same, codes, and ids that the platform or the configuration gave. A reason or a note that somebody typed can name anybody, so it stays. People are `HMAC(salt of the tenant, tenant, kind, id)`: the same person can be followed, and nobody outside can try names. Ids are looked at by the detector of personal data and become a code when it finds something.

**New on record: sign-ins to the console.** `server.staff.signed_in`, `…signed_out`, `…sign_in_failed` did not exist. A ledger that takes nothing does not keep staff out, because they are the ones who put it right; that is counted (`signInsUnrecorded`).

**The way out** is the guard that connectors use: https, a public address or one the operator allowed, pinned, no redirect. The address has no query, so that no secret is written into it. The secret is a reference that must lie where this tenant's lie, so nobody can have the platform send another's.

**Who.** Asked for with `security.manage`, approved with `config.approve`, never by the same person, no emergency way around. Who could switch it off alone could blind the watch alone: switching off needs two as well, and what was recorded until then is still sent for a day, with the switching off last. A move to another address would blind the old receiver just as well, so it gets everything up to the record of the move, for 15 minutes at most: the new one waits meanwhile, and gets everything if the old one is dead.

**Not in the file of a configuration**, because that is moved between deployments and the watch of one is not that of another.

**Tuning.** 100 events in a request, 10 after a failure; 10 seconds for a request; 30 for a turn at one tenant; 8 tenants at once, so that some that hang hold up no others; pauses up to 5 minutes.

**Not done, and left.** Events of the platform's own ledger. Other envelopes, client certificates, a signature over the body. A choice of events by the tenant.
