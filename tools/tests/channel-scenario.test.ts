/** The same conversation on every channel: the web, WhatsApp and the voice. The figures, the questions and the actions are those of the governed turns and of nobody else. Decisions 0124 and 0125. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { figuresOf, scenario, type Heard, type Talker, type Told } from './channel-scenario.js';
import { worldOf, key } from './server-helpers.js';
import { turnOn, voiceTalker } from './voice-kit.js';
import { SHOP, lines } from './whatsapp-kit.js';

const compact = (text: string): string => text.replace(/\s+/g, ' ').trim();

async function webTalker(t: TestContext): Promise<Talker> {
  const web = await worldOf(t);
  const token = web.token(SHOP, 'cust-1');
  const session = await web.session(SHOP, token);
  let actions: any[] = [];
  const heardOnWeb = async (input: object): Promise<Heard> => {
    const { status, json, text } = await web.call(SHOP, '/v1/chat', { token, body: { sessionId: session, idempotencyKey: key(), input } });
    assert.equal(status, 200, text);
    actions = (json.ui as any[]).flatMap((card) => card.actions ?? []);
    return { text: json.text as string, choices: actions.map(({ label }) => label as string) };
  };
  return {
    name: 'web', say: (text) => heardOnWeb({ kind: 'text', text }), outcomes: (id) => web.outcomes(SHOP, id),
    choose: (label) => {
      const action = actions.find((one) => one.label === label);
      return heardOnWeb({ kind: 'ui_action', actionId: action.id, value: action.value });
    },
  };
}

/** As the web tells it: the same steps, the same choices, and every word and figure in what is told here. */
function assertSame(here: readonly Told[], there: readonly Told[]): void {
  assert.deepEqual(here.map(({ step, choices }) => [step, choices]), there.map(({ step, choices }) => [step, choices]));
  for (const [index, { step, text }] of here.entries()) {
    const wanted = there[index]?.text ?? '';
    assert.ok(compact(text).includes(compact(wanted)), `${step}: ${text}\n--- on the web:\n${wanted}`);
    for (const figure of figuresOf(wanted)) assert.ok(text.includes(figure), `${step}: ${figure}`);
  }
}

test('one script, the web and WhatsApp: the same words, figures and choices, and the same receipts', async (t) => {
  const phones = await lines(t);
  const phone = phones.simulator.phone('971500000001', 'AE.first');
  await phones.enter(phone, 'cust-1');
  const heardOnPhone = (received: Awaited<ReturnType<typeof phones.write>>): Heard => ({ text: received.map(({ text }) => text).join('\n\n'), choices: received.flatMap(({ choices }) => choices.map(({ title }) => title)) });
  const onPhone: Talker = { name: 'whatsapp', say: async (text) => heardOnPhone(await phones.write(phone, text)), choose: async (label) => heardOnPhone(await phones.press(phone, label)), outcomes: (id) => phones.outcomes(SHOP, id) };

  assertSame(await scenario(onPhone), await scenario(await webTalker(t)));
});

test('the same script spoken: the same words, figures and choices, and the same receipts', async (t) => {
  const world = await worldOf(t);
  await turnOn(world);
  const speaker = await voiceTalker(world, { token: world.token(SHOP, 'cust-1') });
  assertSame(await scenario(speaker), await scenario(await webTalker(t)));
});
