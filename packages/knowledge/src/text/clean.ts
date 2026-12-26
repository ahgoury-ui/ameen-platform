/**
 * Takes out of a text what a reader would not see: characters without a shape, marks that turn the
 * direction of writing, control characters. What is searched, shown to an approver and quoted to a
 * customer is the same text.
 */
const UNSEEN = /[\p{Cf}\p{Co}\u115f\u1160\u3164\uffa0\u2800\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u034f\u17b4\u17b5\u180b-\u180d]/gu;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufffc]/g;

/** Signs that stand on one letter. No writing needs more of them, and bringing a long row into its order takes the square of its length. */
const STACKED = /(\p{M}{8})(\p{M}+)/gu;

export interface Cleaned {
  readonly text: string;
  /** How many characters were taken out that nobody would have seen. */
  readonly unseen: number;
}

export function clean(text: string): Cleaned {
  let unseen = 0;
  const seen = text.replace(/\r\n?/g, '\n').replace(UNSEEN, () => ((unseen += 1), '')).replace(CONTROL, () => ((unseen += 1), ' '));
  const bare = seen.replace(STACKED, (_all, kept: string, rest: string) => ((unseen += rest.length), kept)).normalize('NFC');
  return { text: bare, unseen };
}

const ANY_UNSEEN = new RegExp(UNSEEN.source, 'u');
// eslint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffc]/;
/** Whether `clean` would take nothing out. Said without bringing signs into their order, which is what takes long. */
export const isClean = (text: string): boolean => !ANY_UNSEEN.test(text) && !ANY_CONTROL.test(text) && !/\p{M}{9}/u.test(text);

/** One line: every run of white space is one space. */
export const oneLine = (text: string): string => text.split(/\s+/u).filter((part) => part !== '').join(' ');
