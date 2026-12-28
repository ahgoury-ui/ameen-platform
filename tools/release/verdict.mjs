/** Which known weaknesses stop a release, from what grype reports. Nothing here asks anybody. */

/** @typedef {{ id: string, package: string, reason: string, until: string }} Accepted */

const STOPS = Object.freeze(['High', 'Critical']);
const DAY_MS = 86_400_000;
/** An exception is a promise to look again, and not a decision for ever. */
export const LONGEST_DAYS = 90;
/** The database is made anew every day. An old one finds nothing new and says so nowhere. */
const OLDEST_DATABASE_DAYS = 5;

/** What is wrong with the list of exceptions itself. @param {unknown} accepted @param {Date} now @returns {string[]} */
export function checkAccepted(accepted, now) {
  if (!Array.isArray(accepted)) return ['accepted is not a list'];
  /** @type {string[]} */
  const wrong = [];
  const today = Date.parse(now.toISOString().slice(0, 10));
  const seen = new Set();
  for (const one of accepted) {
    const { id, package: name, reason, until, ...more } = one ?? {};
    const which = `the exception for ${id ?? '?'} in ${name ?? '?'}`;
    if (![id, name, reason, until].every((word) => typeof word === 'string' && word.trim() !== '') || Object.keys(more).length > 0) wrong.push(`${which} must have id, package, reason and until, and nothing else`);
    else {
      const end = /^\d{4}-\d\d-\d\d$/.test(until) ? Date.parse(until) : Number.NaN;
      if (reason.trim().length < 20) wrong.push(`${which} gives no reason somebody else could judge`);
      if (Number.isNaN(end)) wrong.push(`${which} has no date in until`);
      else if (end < today) wrong.push(`${which} was over on ${until}: correct it, or decide anew`);
      else if (end > today + LONGEST_DAYS * DAY_MS) wrong.push(`${which} is for more than ${LONGEST_DAYS} days`);
    }
    if (seen.has(`${id} ${name}`)) wrong.push(`${which} is there twice`);
    seen.add(`${id} ${name}`);
  }
  return wrong;
}

/** Why a report cannot be believed. @param {any} report @param {string} digest @param {Date} now @returns {string[]} */
function doubts(report, digest, now) {
  /** @type {string[]} */
  const found = [];
  const built = Date.parse(String(report?.descriptor?.db?.status?.built ?? ''));
  if (!Array.isArray(report?.matches)) found.push('the report has no list of findings');
  // Exceptions are ours alone, with a reason and an end. Whatever grype was told to leave out was told by somebody else.
  if ((report?.ignoredMatches ?? []).length > 0) found.push(`the scan left ${report.ignoredMatches.length} findings out by a setting that is not ours`);
  if (report?.source?.target?.manifestDigest !== digest) found.push(`the report is about ${report?.source?.target?.manifestDigest ?? 'nothing it names'}, and not about ${digest}`);
  if (report?.distro?.name !== 'debian') found.push('the report does not know the system in the image, so it looked at none of its packages');
  if (!(now.getTime() - built < OLDEST_DATABASE_DAYS * DAY_MS)) found.push(`the database of weaknesses is not of the last ${OLDEST_DATABASE_DAYS} days`);
  return found;
}

/**
 * @param {any} report JSON of grype for one image
 * @param {{ digest: string, accepted: unknown, now: Date }} options
 * @returns {{ stops: string[], passes: string[] }} what stops the release, and what is known and does not
 */
export function judge(report, { digest, accepted, now }) {
  const stops = [...doubts(report, digest, now), ...checkAccepted(accepted, now)];
  const exceptions = /** @type {Accepted[]} */ (Array.isArray(accepted) ? accepted : []);
  /** @type {Set<string>} */
  const passes = new Set();
  /** @type {Set<string>} */
  const found = new Set();
  for (const { vulnerability, artifact, relatedVulnerabilities = [] } of Array.isArray(report?.matches) ? report.matches : []) {
    const { id, severity, fix } = vulnerability;
    const line = `${id} (${String(severity).toLowerCase()}) in ${artifact.name} ${artifact.version}`;
    const corrected = fix?.state === 'fixed' || (fix?.versions ?? []).length > 0;
    // A word for how bad it is that nobody here knows counts as bad.
    const bad = STOPS.includes(severity) || !['Unknown', 'Negligible', 'Low', 'Medium'].includes(severity);
    const names = [id, ...relatedVulnerabilities.map((/** @type {any} */ other) => other.id)];
    const exception = exceptions.find((one) => names.includes(one?.id) && one.package === artifact.name);
    if (!bad || !corrected) passes.add(`${line}${bad ? ': there is no corrected version yet' : ''}`);
    else if (exception) passes.add(`${line}: accepted until ${exception.until}, because ${exception.reason}`);
    else found.add(`${line}: corrected in ${(fix.versions ?? []).join(', ') || 'a later version'}`);
  }
  return { stops: [...stops, ...found], passes: [...passes] };
}
