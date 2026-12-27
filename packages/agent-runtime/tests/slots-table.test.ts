/**
 * What the customer wrote, and what the gateway receives for it. A value that is not read exactly
 * is asked for again and never guessed. Dates and times are read in the tenant's time zone, which
 * the deployment gives; without one only a moment that states its own offset is taken.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonValue, SlotDef } from '@ameen/kernel';
import { ownMoney } from '../src/money.js';
import { inOtherMoney, valueFor } from '../src/slots.js';
import type { When } from '../src/when.js';
import { SECTIONS, START, harness } from './harness.js';

// The stand-in clock stands at 2026-12-24T08:00Z: noon of the 24th in Dubai.
const DUBAI: When = { now: START, zone: 'Asia/Dubai' };
const NO_ZONE: When = { now: START };
const slot = (type: SlotDef['type'], values?: readonly string[]): SlotDef => ({ name: 'x', type, required: true, description: 'x', ...(values ? { values: [...values] } : {}) });
const NOT_TAKEN = undefined;

type Row = readonly [written: string, received: JsonValue | undefined];

function table(name: string, definition: SlotDef, when: When, rows: readonly Row[]): void {
  test(name, () => {
    for (const [written, received] of rows) assert.deepEqual(valueFor(definition, written, when), received, `${JSON.stringify(written)} as ${definition.type}`);
  });
}

table('moments keep their time of day, in the tenant\'s zone', slot('datetime'), DUBAI, [
  ['2027-01-05 06:30', '2027-01-05T06:30:00+04:00'],
  ['2027-01-05T06:30', '2027-01-05T06:30:00+04:00'],
  ['2027-01-05 at 6:30 am', '2027-01-05T06:30:00+04:00'],
  ['2027-01-05 6:30pm', '2027-01-05T18:30:00+04:00'],
  ['5 January 2027 at 06:30', '2027-01-05T06:30:00+04:00'],
  ['January 5, 2027 18:45', '2027-01-05T18:45:00+04:00'],
  ['٢٠٢٧-٠١-٠٥ ٠٦:٣٠', '2027-01-05T06:30:00+04:00'],
  ['5 يناير 2027 الساعة 6:30 م', '2027-01-05T18:30:00+04:00'],
  ['5 يناير 2027 الساعة 6:30 ص', '2027-01-05T06:30:00+04:00'],
  ['tomorrow at 7am', '2026-12-25T07:00:00+04:00'],
  ['tomorrow 07:15', '2026-12-25T07:15:00+04:00'],
  ['today at 18:00', '2026-12-24T18:00:00+04:00'],
  ['غدا الساعة 7:30 ص', '2026-12-25T07:30:00+04:00'],
  ['12 am tomorrow', '2026-12-25T00:00:00+04:00'],
  ['12 pm tomorrow', '2026-12-25T12:00:00+04:00'],
  // A moment that says where it is keeps that.
  ['2027-01-05T06:30:00Z', '2027-01-05T06:30:00Z'],
  ['2027-01-05T06:30:00+01:00', '2027-01-05T06:30:00+01:00'],
  // No time of day, or no single reading: asked again.
  ['2027-01-05', NOT_TAKEN],
  ['tomorrow', NOT_TAKEN],
  ['5 January at 06:30', NOT_TAKEN],
  ['05/06/2027 06:30', NOT_TAKEN],
  ['2027-01-05 25:00', NOT_TAKEN],
  ['2027-01-05 06:30 or 07:30', NOT_TAKEN],
  // Anything left beside the date and the time is not guessed away.
  ['5 January 2027 at 6:30 in the evening', NOT_TAKEN],
  ['5 يناير 2027 6:30 في المساء', NOT_TAKEN],
  ['today or tomorrow at 18:00', NOT_TAKEN],
  ['today at 18:00 London time', NOT_TAKEN],
  ['2027-01-05 18:00 GMT', NOT_TAKEN],
  ['2027-01-05 06:30 sharp, I think', NOT_TAKEN],
  ['2027-02-30 06:30', NOT_TAKEN],
  ['next week some time', NOT_TAKEN],
  ['6:30', NOT_TAKEN],
  ['', NOT_TAKEN],
]);

table('without a zone only a moment that states its own offset is taken', slot('datetime'), NO_ZONE, [
  ['2027-01-05T06:30:00Z', '2027-01-05T06:30:00Z'],
  ['2027-01-05T06:30:00-05:00', '2027-01-05T06:30:00-05:00'],
  ['2027-01-05 06:30', NOT_TAKEN],
  ['tomorrow at 7am', NOT_TAKEN],
]);

table('dates: one full date in any common form, or a day named from today in the tenant\'s zone', slot('date'), DUBAI, [
  ['2027-01-05', '2027-01-05'],
  ['5 January 2027', '2027-01-05'],
  ['January 5th, 2027', '2027-01-05'],
  ['13/01/2027', '2027-01-13'],
  ['٥ يناير ٢٠٢٧', '2027-01-05'],
  ['today', '2026-12-24'],
  ['tomorrow', '2026-12-25'],
  ['yesterday', '2026-12-23'],
  ['the day after tomorrow', '2026-12-26'],
  ['غدا', '2026-12-25'],
  ['اليوم', '2026-12-24'],
  // Day and month could be either way round, a year is missing, two dates, no date.
  ['05/06/2027', NOT_TAKEN],
  ['5 January', NOT_TAKEN],
  ['2027-01-05 or 2027-01-06', NOT_TAKEN],
  ['today or tomorrow', NOT_TAKEN],
  ['5 January 2027 maybe', NOT_TAKEN],
  ['on 5 January 2027, please', '2027-01-05'],
  ['2027-13-01', NOT_TAKEN],
  ['soon', NOT_TAKEN],
]);

table('a day named from today needs the zone: late in the evening in Dubai is already tomorrow there', slot('date'), { now: Date.parse('2026-12-24T21:30:00Z'), zone: 'Asia/Dubai' }, [['today', '2026-12-25'], ['tomorrow', '2026-12-26']]);
table('a day named from today is not taken without a zone', slot('date'), NO_ZONE, [['today', NOT_TAKEN], ['tomorrow', NOT_TAKEN], ['2027-01-05', '2027-01-05']]);

table('numbers: the whole answer is one number, in any digits, with or without separators', slot('number'), DUBAI, [
  ['300', 300], ['1,500', 1500], ['1,500.75', 1500.75], ['١٥٠٠', 1500], ['۱۵۰۰', 1500], ['٣٠٠٫٥', 300.5], ['-4', -4], ['0.5', 0.5], [' 12 ', 12],
  ['300 or 400', NOT_TAKEN], ['about 300', NOT_TAKEN], ['1,50', NOT_TAKEN], ['12abc', NOT_TAKEN], ['three hundred', NOT_TAKEN], ['1.2.3', NOT_TAKEN], ['', NOT_TAKEN],
]);

table('whole numbers take no fraction', slot('integer'), DUBAI, [['3', 3], ['٣', 3], ['1,000', 1000], ['3.5', NOT_TAKEN], ['3 or 4', NOT_TAKEN]]);

table('amounts: a decimal that is not negative, as the gateway takes it, and nothing beside the figure: a currency is not dropped', slot('amount'), DUBAI, [
  ['500', '500'], ['1,250.50', '1250.5'], ['٥٠٠', '500'],
  ['500 USD', NOT_TAKEN], ['500 AED', NOT_TAKEN], ['AED 500', NOT_TAKEN], ['٥٠٠ AED', NOT_TAKEN], ['$500', NOT_TAKEN],
  ['-500', NOT_TAKEN], ['500 or 600', NOT_TAKEN], ['a few hundred', NOT_TAKEN], ['500 dirhams maybe', NOT_TAKEN],
]);

const AED = ownMoney({ code: 'AED', words: ['dh', 'dhs', 'dirham', 'dirhams', 'UAE dirhams', 'درهم', 'دراهم', 'درهم إماراتي', 'د.إ'], others: ['Moroccan dirhams', 'درهم مغربي'] });
const DOLLARS = ownMoney({ code: 'USD', words: ['$', 'US$', 'dollars', 'دولار'], others: [] });

test('amounts: the currency the action counts in may stand on either side of the figure, as a code, a sign or a word in both languages; another one may not', () => {
  for (const [written, amount] of [['500 AED', '500'], ['AED 500', '500'], ['aed500', '500'], ['500aed', '500'], ['AED: 500', '500'], ['500 dirhams', '500'], ['500 UAE dirhams', '500'], ['Dhs. 500', '500'], ['٥٠٠ درهم', '500'], ['٥٠٠ دِرْهَم', '500'], ['٥٠٠ درهم إماراتي', '500'], ['درهم ٥٠٠', '500'], ['500 د.إ', '500'], ['1,500.50 AED', '1500.5'], ['AED 1,500.50', '1500.5'], ['١٬٥٠٠٫٥٠ درهم', '1500.5'], ['500', '500']] as const) {
    assert.equal(valueFor(slot('amount'), written, DUBAI, AED), amount, written);
    assert.equal(inOtherMoney(written, AED), false, written);
  }
  for (const written of ['500 USD', 'USD 500', '$500', '500 dollars', '٥٠٠ دولار', '500 Moroccan dirhams', 'Moroccan dirhams 500', '٥٠٠ درهم مغربي', 'درهم مغربي ٥٠٠', 'USD 500 AED', '500 AED USD']) {
    assert.equal(valueFor(slot('amount'), written, DUBAI, AED), undefined, written);
    assert.equal(inOtherMoney(written, AED), true, written);
  }
  for (const written of ['-500 AED', 'AED -500', '500 or 600 AED', '500k AED', '5 thousand AED', '1,50 AED', 'AED', '500 aeds']) assert.equal(valueFor(slot('amount'), written, DUBAI, AED), undefined, written);
  // A number that is no amount has no currency.
  assert.equal(valueFor(slot('number'), '500 AED', DUBAI, AED), undefined);
  for (const written of ['$500', 'US$500', '500 USD', '500 dollars', '٥٠٠ دولار']) assert.equal(valueFor(slot('amount'), written, DUBAI, DOLLARS), '500', written);
  for (const written of ['A$500', '500 AED', '500 Canadian dollars']) assert.equal(valueFor(slot('amount'), written, DUBAI, DOLLARS), undefined, written);
});

table('one of the listed values, by its own word; two of them named is none', slot('enum', ['late', 'mistake']), DUBAI, [
  ['late', 'late'], ['LATE', 'late'], ['it was late', 'late'], ['a mistake', 'mistake'],
  ['late or mistake', NOT_TAKEN], ['later', NOT_TAKEN], ['something else', NOT_TAKEN], ['', NOT_TAKEN],
]);

table('yes or no', slot('boolean'), DUBAI, [['yes', true], ['no', false], ['نعم', true], ['لا', false], ['true', true], ['false', false], ['maybe', NOT_TAKEN], ['yes and no', NOT_TAKEN]]);

const GIFT = (SECTIONS['agents'] as { id: string; subAgents: { id: string; actions: string[] }[] }[]).map((agent) => (agent.id !== 'orders' ? agent : { ...agent, subAgents: agent.subAgents.map((sub) => (sub.id === 'changes' ? { ...sub, actions: [...sub.actions, 'orders.gift'] } : sub)) }));

test('through the whole engine: the time of day the customer wrote is the time the gateway receives, and a date alone is asked about again', async () => {
  const sections = { agents: GIFT as unknown as JsonValue, tools: [...(SECTIONS['tools'] as JsonValue[]), { actionId: 'orders.gift', slotHints: { when: { patterns: [{ pattern: '\\bon (.+)$' }] } } }] };
  const h = harness({ sections });
  await h.tell({ kind: 'ui_action', actionId: 'x', value: { choose: 'orders.gift' } });
  await h.tell('ab-1001');
  await h.tell('yes');
  await h.tell('yes');
  assert.deepEqual(h.requests.at(-1)?.args, { order: 'ab-1001', wrap: true }, 'the moment is not required and was not given');
  const typed = harness({ sections, runtime: {} });
  const view = await typed.tell({ kind: 'ui_action', actionId: 'x', value: { choose: 'orders.gift' } });
  assert.equal(view.response.status, 'needs_input');
  await typed.tell({ kind: 'ui_action', actionId: 'fill', value: { slot: 'when', value: '2027-01-05 06:30' } });
  await typed.tell('ab-1001');
  await typed.tell('no');
  await typed.tell('yes');
  assert.deepEqual(typed.requests.at(-1)?.args, { order: 'ab-1001', wrap: false, when: '2027-01-05T06:30:00+04:00' });
  const dateOnly = harness({ sections });
  await dateOnly.tell({ kind: 'ui_action', actionId: 'x', value: { choose: 'orders.gift' } });
  const again = await dateOnly.tell({ kind: 'ui_action', actionId: 'fill', value: { slot: 'when', value: '2027-01-05' } });
  assert.match(again.response.text, /time of day/);
  assert.equal(dateOnly.requests.filter(({ actionId }) => actionId === 'orders.gift').length, 0);
});
