/** A case in the words the customer reads: where it stands, what became of it, and the way out of it. */
import type { Locale, LocalizedText, UiPayload } from '@ameen/kernel';
import { say, type MessageId } from '../messages.js';
import { localized } from '../text.js';
import { presenceOf, type HandoffSettings } from './settings.js';
import { CASE_BOUNDS, type CaseEnd, type CaseState, type Said } from './types.js';

/** What a press on the way out carries. */
export const LEAVE = 'leave_case';

export const titled = (title: LocalizedText, locale: Locale, name = ''): string => localized(title, locale) || localized(title, 'en') || Object.values(title)[0] || name;

/** Whether somebody is there, as far as the hours of the queue say. */
function hoursText(settings: HandoffSettings | null, queue: string, locale: Locale, now: number, zone: string | undefined): string[] {
  const found = settings?.queues.find(({ name }) => name === queue);
  const presence = found && presenceOf(found, now, zone);
  if (!presence || presence.there) return [];
  if (!presence.next) return [say('caseAway', locale)];
  const { day, time, inDays } = presence.next;
  return [say('caseAwayUntil', locale, { when: say(inDays === 0 ? 'today' : inDays === 1 ? 'tomorrow' : day, locale, { time }) })];
}

function aheadText(ahead: number | undefined, locale: Locale): string[] {
  if (ahead === undefined) return [];
  if (ahead >= CASE_BOUNDS.ahead) return [say('caseAheadMany', locale, { count: CASE_BOUNDS.ahead })];
  return [ahead === 0 ? say('caseAheadNone', locale) : ahead === 1 ? say('caseAheadOne', locale) : say('caseAhead', locale, { count: ahead })];
}

export interface Around {
  readonly settings: HandoffSettings | null;
  readonly locale: Locale;
  readonly now: number;
  readonly zone?: string;
  /** How many cases of the queue have waited longer. Not known: nothing is said of it. */
  readonly ahead?: number;
}

/** Where a case stands, for the customer who is told of it by an answer. */
export function standing(state: CaseState, how: 'caseOpened' | 'caseJoined' | 'caseWaits', { settings, locale, now, zone, ahead }: Around): string {
  const queue = titled(state.title, locale, state.queue);
  if (state.phase === 'taken') return say('caseJoinedTaken', locale, { queue });
  return [say(how, locale, { queue }), ...aheadText(ahead, locale), ...hoursText(settings, state.queue, locale, now, zone)].join(' ');
}

const ENDS: Readonly<Record<CaseEnd, MessageId>> = { solved: 'caseSolved', to_assistant: 'caseGivenBack', left: 'caseLeft', nobody: 'caseNobody', silent: 'caseSilent', too_long: 'caseTooLong' };

/** What became of a case, or the words of a person, as the customer is given them. */
export function wordsOf(said: Said, state: CaseState, locale: Locale): string {
  const queue = titled(said.title, locale, state.queue);
  if (said.what === 'message') return said.text ?? '';
  if (said.what === 'taken') return say('caseTaken', locale, { queue });
  if (said.what === 'released') return say('caseReleased', locale, { queue });
  const had = state.said.some(({ what }) => what === 'taken');
  const end = said.end === 'nobody' && had ? 'caseNobodyAgain' : ENDS[said.end ?? 'solved'];
  // Who was silent only while it waited hears no word of an assistant that comes back: it was there all the time.
  return [say(end, locale, { queue }), ...(had ? [say('caseBack', locale)] : [])].join(' ');
}

/** The card that says where the case stands and lets the customer leave it. */
export const leaveCard = (state: CaseState, text: string, locale: Locale): UiPayload => ({
  component: 'handoff', version: 1, props: { state: state.phase, queue: titled(state.title, locale, state.queue) }, fallbackText: text, actions: [{ id: LEAVE, label: say('caseLeave', locale), kind: 'reply' }],
});
