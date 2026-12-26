/** What the made-up systems of a demo tenant answer and what its documents say is the same: the same question may be answered by either. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

const at = (path: string): URL => new URL(`../../packs/${path}`, import.meta.url);

/** Of each thing both tell of: where the system tells it, and how the document puts it. */
const FACTS: Readonly<Record<string, readonly (readonly [what: string, system: RegExp, document: RegExp])[]>> = {
  hospitality: [
    ['the pool', /"Pool","hours":"07:00 to 21:00"/, /pool is open from 7:00 to 21:00/], ['the gym', /"Gym","hours":"All day and night"/, /gym is open day and night/], ['parking', /"Parking","hours":"All day, 30 AED a day"/, /Parking under the building costs 30 AED a day/],
    ['pets', /Dogs up to 10 kilograms, for 60 AED a night\. No other pets/, /Dogs up to 10 kilograms may stay for 60 AED a night\. Cats and larger dogs are not accepted/], ['smoking', /On the terrace only\. Smoking in a room costs 500 AED/, /Smoking in a room costs 500 AED.*on the terrace/],
    ['breakfast', /"Garden restaurant","breakfast":"06:30 to 10:30"/, /Breakfast is served from 6:30 to 10:30 in the garden restaurant/], ['late departure', /"Until 16:00 when the room is free, for half of the price of a night"/, /Late departure until 16:00 costs half of the price of a night/],
  ],
  bank: [
    ['a lost card', /"Replacement of a lost card","amount":25/, /replacement for a lost card costs 25 AED/], ['the yearly fee', /"Demo Classic".*?"No yearly fee"/, /classic card has no yearly fee/], ['branches', /("open":"08:30 to 15:00, Sunday to Thursday".*){2}"usual":"08:30 to 15:00","friday":"Closed"/, /open from Sunday to Thursday, 8:30 to 15:00/],
  ],
};
/** What the systems said before and no document does. */
const GONE: Readonly<Record<string, RegExp>> = { hospitality: /07:00 to 20:00|free for guests"|except assistance dogs|AED 150/, bank: /"Replacement card"|08:00 to 15:00|09:00 to 16:00/ };

for (const [pack, facts] of Object.entries(FACTS)) {
  test(`the demo systems and the demo documents agree: ${pack}`, async () => {
    const files = (await readdir(at(`${pack}/fixtures/`))).sort();
    const systems = (await Promise.all(files.map(async (name) => JSON.stringify(JSON.parse(await readFile(at(`${pack}/fixtures/${name}`), 'utf8')))))).join('\n').replace(/\n/g, ' ');
    const documents = (await readFile(at(`${pack}/evals/knowledge.documents.jsonl`), 'utf8')).split('\n').filter((line) => line !== '').map((line) => (JSON.parse(line) as { text: string }).text).join(' ');
    for (const [what, system, document] of facts) {
      assert.match(systems, system, `${what}: the system`);
      assert.match(documents, document, `${what}: the document`);
    }
    assert.doesNotMatch(systems, GONE[pack] as RegExp);
  });
}
