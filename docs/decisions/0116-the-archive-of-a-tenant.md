# 0116 — The archive of a tenant

Date: 2026-12-29. Work package: WP15, part C. How to use it: the guide [Evidence](../guides/evidence.md#everything-of-a-tenant).

**Read from the store, not from the modules.** The archive asks the store which groups of things it has of a tenant and writes each group on. A list in one place says of every group whether it goes along or stays behind, and why.
- *An export function in each module* was refused. A module that forgets one leaves a gap that nobody sees.
- A group that is not on the list is not taken, because it might hold a secret. It is named in the signed file as not known, and a test with a fully furnished tenant fails.
- The kind of store is part of each path, because one name may stand for two things.

**It leaves in the parcel of [0115](0115-signed-parcels.md)**: signed, checked offline, a file changed, missing or added is seen. Nothing of it leaves before `tenant.archive.started` is in the ledger, and its end only after `tenant.archive.created` is. A download that breaks off is on record as `tenant.archive.broken_off`. The ledger comes last and whole, as the export that the tool already checks.

**Two people, one of whom answers for privacy.** All customers' personal data leave at once, so it is a change of its own kind, `tenant.archive`: `tenant.manage` asks and `privacy.manage` decides. Nobody can open it alone in an emergency. The person who asked can fetch it for 24 hours, more than once, because a long download may break off. Each time is on record before it begins, with an id of its own.
- *A direct download for administrators* was refused: one stolen session would take everything.
- The privacy role can decide on changes since then. It decides on this kind only; what it may not approve is refused as before.

**No secret, nothing to act with.** Of secrets the store knows only the names of their places. Left behind are API keys with their digests, sessions, and what a customer needs to say yes. Whatever is called token, secret, password, API key or private key in a record is blanked in addition.

**Originals.** The platform keeps the files that pictures and scans were read from, and those are in the archive byte for byte. Of other documents it has only ever kept the text. Pages that were drawn for the staff to compare are left out, because they are made from the original.

**Memory.** Records are read 50 at a time and written in files of about 4 MiB. One whole conversation turn, one original (at most 6 MiB) and the configuration (at most 2 MiB; longer ones are left out as a bundle, and said to be) are held at once. The lists of documents' names are held as well.

**Limits.** The console keeps the file in the browser's memory until it is saved; a direct request does not. It is not a picture of one moment: what changes while it is made may be in it or not, so the assistant is to be stopped first. The platform cannot read it back in. Records of the operator about the tenant, such as which models are in service, are not the tenant's and are not in it.
