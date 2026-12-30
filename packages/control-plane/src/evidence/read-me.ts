/** What a pack of evidence says about itself to whoever opens it, and where it ends. */
import type { Framework } from './frameworks.js';
import type { Period } from './pack.js';
import type { Span } from './records.js';

const REMOVED = 'were removed, because the time they are kept for was over';

/** For the signed list: only when the period asks for more than there is. */
export const beganOf = ({ began }: Span): { readonly recordsSince?: string; readonly earlierRecords?: string } => (began === undefined ? {} : { recordsSince: began.at, earlierRecords: began.removed ? REMOVED.replace('were ', '') : 'none were written' });

export function readMe(tenantId: string, { name, note }: Framework, { from, to }: Pick<Period, 'from' | 'to'>, { began }: Span): Uint8Array {
  return new TextEncoder().encode(`Evidence of ${tenantId} for: ${name}
From ${from} to ${to}, days in UTC.
${began === undefined ? '' : `There are records only since ${began.at}. ${began.removed ? `Earlier ones ${REMOVED}.` : 'No earlier ones were written.'}
`}The other lists hold what is still kept on the day this pack was made.

This is a collection of records and a table of what the platform does beside what the framework
asks for. It is designed to support compliance with it. It is no statement that a requirement is
met, no audit and no legal advice.
${note}

mapping.json        each clause: whose it is, what contributes to it, how far the clause was
                    confirmed ("mark"), what the controls it rests on do not do ("limits"),
                    and the gaps, listed once more by themselves
controls.json       what contributes, where in the source it is shown, and how many records of
                    the period show it at work
records/            the ledger of the period, record after record, with the digests of each
                    record. A line with "missing" stands for numbers that hold no record,
                    lost in a failure that a recovery accepted: integrity.json says what was
                    found. The line alone shows nothing: that the ledger holds none of them
                    is shown only by an export of the ledger (--against). The manifest counts
                    the numbers of the period, not the records
changes.json        changes that needed a second person: who asked, who decided, when
break-glass.json    emergencies in which the second person came afterwards: those of the period,
                    and earlier ones that were looked at in it or later, or by nobody yet
models.json         the models that answer or answered here, and what their examination found
consent.json        the texts people agree to, and how often they did in the period
data-requests.json  what people asked about their data, and whether it was answered in time; open
                    and late are of the day this pack was made, not of the last day of the period
retention.json      how long each kind of data is kept
integrity.json      what the platform found when it checked its whole ledger for this pack
manifest.json       the list of all files with their digests; signature.json signs it

To check it: npm run verify:ledger -- <this file> --keys <public keys of the operator>
Take the keys from the operator, not from this file. That shows that no file was changed, removed
or added and that the records follow each other. The members that name the people who are served
are masked, and in every other text what looks like a number or an e-mail address of somebody.
What staff wrote in their own words, such as a reason or a note, stays otherwise as it is: names
and postal addresses in it are not recognised. Read changes.json, break-glass.json and records/
before this file is passed on. Names of staff are not masked. Because of the mask the
digest of a record cannot be made again from what is here. Whoever may hold an export of the whole
ledger adds --against <export.jsonl>, and every record is held against it, and every number that
a line names as missing: a record that the ledger holds and this file leaves out is found so.
`);
}
