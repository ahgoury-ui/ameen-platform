/** Trials that people make for themselves: whether anybody can, which there are, and how one ends before its time. No address is shown anywhere. */
import { REASON, col, get, type Row, type Screen } from '../definition.js';

const TRIALS = get('/platform/trials');
const signUp = (row: Row): Row => (row['signUp'] ?? {}) as Row;

export const trialScreens: readonly Screen[] = [
  {
    id: 'trials', level: 'platform', group: 'platform', title: 's.trials', intro: 'i.trials',
    blocks: [
      {
        kind: 'facts', id: 'sign-up', title: 's.signUp', hint: 'h.signUp', read: TRIALS,
        facts: [
          col('l.signUpConfigured', 'signUp.configured', 'flag'), col('l.signUpOpen', 'signUp.open', 'flag'), col('l.plan', 'signUp.plan.id', 'code'), col('l.version', 'signUp.plan.version'), col('l.lettersBy', 'signUp.mail', 'state'),
          col('l.placesTaken', 'signUp.places', 'count'), col('l.placesAll', 'signUp.limits.atOnce', 'count'), col('l.trialsToday', 'signUp.today', 'count'), col('l.trialsPerDay', 'signUp.limits.perDay', 'count'), col('l.lettersPerDay', 'signUp.limits.mailsPerDay', 'count'), col('l.perNetwork', 'signUp.limits.perNetwork', 'count'), col('l.perAddress', 'signUp.limits.perAddress', 'count'), col('l.trialDays', 'signUp.limits.days', 'count'),
        ],
        actions: [
          { id: 'open', method: 'POST', path: '/platform/trials/sign-up', title: 'a.openSignUp', hint: 'h.openSignUp', when: (row) => signUp(row)['configured'] === true && signUp(row)['open'] !== true, fields: [{ name: 'plan', label: 'l.plan', kind: 'text' }, { name: 'version', label: 'l.version', kind: 'number' }, REASON] },
          // Also where it is closed: what somebody asked for before this opens nothing any more.
          { id: 'close', method: 'POST', path: '/platform/trials/sign-up/close', title: 'a.closeSignUp', hint: 'h.closeSignUp', grave: true, fields: [REASON] },
          { id: 'find', method: 'POST', path: '/platform/trials/find', title: 'a.findTrial', hint: 'h.findTrial', fields: [{ name: 'address', label: 'l.mailAddress', kind: 'text' }], answer: 'show' },
        ],
      },
      {
        kind: 'list', id: 'all', title: 's.trialsThere', hint: 'h.trialsThere', read: TRIALS,
        columns: [col('l.id', 'id', 'code'), col('l.status', 'state', 'state'), col('l.pack', 'pack', 'code'), col('l.language', 'locale', 'code'), col('l.plan', 'plan.id', 'code'), col('l.version', 'plan.version'), col('l.since', 'madeAt', 'time'), col('l.trialEnds', 'endsAt', 'time'), col('l.warned', 'warned', 'flag'), col('l.endsWhy', 'why', 'state')],
        rowActions: [{ id: 'end', method: 'POST', path: '/platform/trials/:id/end', title: 'a.endTrial', hint: 'h.endTrial', grave: true, when: ({ state }) => state !== 'ending', fields: [REASON] }],
      },
    ],
  },
];
