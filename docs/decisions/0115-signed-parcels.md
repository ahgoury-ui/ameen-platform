# 0115 — Evidence leaves as a signed parcel

Date: 2026-12-29. Work package: WP15, part C. How to use it: the guide [Evidence](../guides/evidence.md).

**One form for everything that leaves.** A pack of evidence and the archive of a tenant ([0116](0116-the-archive-of-a-tenant.md)) are a `tar` file that every system opens. It holds the files, then `manifest.json` with the digest and length of each, then `signature.json`. The signing key is that of the ledger.
- *A zip file* holds its list in a place where two programs can read two different lists. *One large JSON file* cannot be made or checked without holding it whole.
- The writer makes a `tar` in one way only, and the verifier accepts that one way only: no links, no paths that lead elsewhere, nothing after the end, no header that can be read in two ways.
- The list comes last, because the digests are known only then. So neither side holds more than one file, at most 32 MiB. Whoever gets a file that ends early gets no list, and so no parcel.
- Changed, missing, added, renamed, repeated or placed behind the list: each is refused, and each was seen failing in a test.
- The tool gives one verdict, that of the parcel. Of a list whose signature does not hold it repeats nothing, and a sign that could end a line is written out: what a file says must not be able to look like a verdict.

**On record before the first byte, and again before the end.** Who takes what is written to the ledger before anything is sent: a refusal, and no file, if it cannot be. The signature is made, its digest is written to the ledger, and only then the list and the signature are sent. A file that ended early is recorded as broken off, with whether the reader left or the making failed. One that was started and has no end was cut off with the server.
- *Only the entry at the end* was how this first stood, and it was wrong. Without the list there is no parcel that verifies, but the files before it are readable, and whoever broke off the download just before the end had them all with nothing on record.
- A reader who takes nothing for a minute is let go: one file of a tenant is made at a time, and nobody may hold that place by standing still.

**What an auditor needs, and nobody who is served.** Everything in a pack goes through the same mask as what an auditor sees in the console. In addition the digests of persons are taken out: a digest of a customer number can be found by trying numbers, and one that is the same in every record would tell what one person did in a year. Names of staff stay, because who decided is what an auditor asks. Free text of staff is searched for numbers and e-mail addresses. A name or a postal address in it is not recognised and stays, so the pack, the guide and the console say that it has to be read before it is passed on.
- So the digest of a record cannot be made again from the pack. The pack shows that the records follow each other and that the platform signed them. With `--against` the tool holds each record against an export of the ledger, by whoever may have one.
- *Leaving the masked fields' digests in* was refused: the values are short and can be guessed.

**It says where it ends.** When the period asks for more than the ledger still has, the signed list says since when there are records, and whether earlier ones were removed or never written. A review of an emergency may come long after it, so those that nobody had looked at when the period began are in the pack, however old.

**Nothing of others.** The platform's own ledger, on which models are put into service, is not in a pack. In its place are the models that answered this tenant, with the findings on its own packs. For controls whose records are on that ledger the pack says so and gives no number.

**Who.** A permission of its own, `evidence.create`: the auditor, risk and the administrators. The auditor still changes nothing: the only trace a pack leaves is that it was begun, and how that ended. The packs are not kept, only their digests (`evidence.packs`), so nobody finds an old one in the database.

**Limits.** One pack of a tenant at a time on each server. The integrity check reads the whole ledger at the end: while it runs nothing is sent, and a proxy that waits for less than that takes time breaks the connection. A period has at most 400 days. A signature shows who made a pack, not that the clock of the server was right.
