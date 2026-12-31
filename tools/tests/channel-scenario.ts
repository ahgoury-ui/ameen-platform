/**
 * One conversation, for every channel there is: what a customer asks, what they are told, and what
 * becomes of it. A channel gives a way to say something and to choose something, and is then held
 * to the same figures, the same questions and the same actions as the web.
 */
import assert from 'node:assert/strict';

export interface Heard {
  /** Everything that was said, with its question. */
  readonly text: string;
  readonly choices: readonly string[];
}
export interface Talker {
  readonly name: string;
  say(text: string): Promise<Heard>;
  /** Presses a button, or says it where there is none. */
  choose(label: string): Promise<Heard>;
  /** What became of the requests for an action so far, from the receipts of the ledger. */
  outcomes(actionId: string): Promise<readonly string[]>;
}
export interface Told {
  readonly step: string;
  readonly text: string;
  readonly choices: readonly string[];
}

const CANCEL = 'orders.cancel_order';
/** Figures as they are said: amounts, times and numbers of orders. */
export const figuresOf = (text: string): string[] => text.match(/[A-Z]{2,3}-?\s?\d[\d.,:-]*\d|\d[\d.,:-]*\d|\d/g) ?? [];

/** Runs the conversation. What was told is given back, so that two channels can be compared. */
export async function scenario(talker: Talker): Promise<readonly Told[]> {
  const told: Told[] = [];
  const step = async (name: string, heard: Promise<Heard>): Promise<Heard> => {
    const { text, choices } = await heard;
    told.push({ step: name, text, choices });
    return { text, choices };
  };
  const { say, choose } = talker;
  const changes = async (): Promise<readonly string[]> => (await talker.outcomes(CANCEL)).filter((outcome) => outcome === 'executed');

  const order = await step('looks', say('where is my order DS-20417'));
  assert.match(order.text, /DS-20417/, talker.name);
  assert.ok(figuresOf(order.text).length > 1, `${talker.name}: ${order.text}`);

  const question = await step('asks for a change', say('cancel order DS-20417'));
  assert.match(question.text, /DS-20417/);
  assert.deepEqual(question.choices, ['Confirm', 'Cancel'], talker.name);
  assert.deepEqual(await changes(), [], `${talker.name}: nothing is done before a yes`);

  await step('says something else', say('hmm, let me think'));
  assert.deepEqual(await changes(), [], `${talker.name}: that is no yes`);

  await step('asks again', say('cancel order DS-20417'));
  await step('declines', choose('Cancel'));
  assert.deepEqual(await changes(), [], `${talker.name}: a no is a no`);

  await step('asks once more', say('cancel order DS-20417'));
  const done = await step('confirms', choose('Confirm'));
  assert.match(done.text, /cancelled/i);
  assert.equal((await changes()).length, 1, `${talker.name}: done once`);

  await step('asks in words', say('cancel order DS-20417'));
  await step('says yes', say('yes'));
  assert.equal((await changes()).length, 2, `${talker.name}: a clear yes to the question just asked`);

  await step('says yes to nothing', say('yes'));
  assert.equal((await changes()).length, 2);
  return told;
}
