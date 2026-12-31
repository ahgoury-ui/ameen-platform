/**
 * What two people do in the wizard to connect a system of their own, as the calls the console
 * makes and nothing else: no file, no code, no call the console does not have. Once with an
 * OpenAPI document and once with a tool server. Part of the end-to-end script, and run by tests.
 */
import assert from 'node:assert/strict';

/** @typedef {(path: string, body?: unknown, method?: string) => Promise<any>} Ask one person at the admin API of one tenant; anything but a 200 rejects */
/** @typedef {{ readonly title: string, readonly connection: Record<string, unknown>, readonly source: Record<string, unknown>, readonly read: string, readonly write: string, readonly settle: (choices: Record<string, any>) => void, readonly say: readonly string[], readonly looked: RegExp, readonly asked: RegExp, readonly done: RegExp }} Journey */

/** What a person settles about the read and the change of each system. @param {string} systems @returns {{ readonly openapi: Journey, readonly tools: Journey }} */
export const journeys = (systems) => ({
  openapi: {
    title: 'Deliveries', connection: { id: 'deliveries', kind: 'rest', displayName: 'Deliveries', region: 'local', location: `${systems}/deliveries` }, source: { url: `${systems}/deliveries/openapi.json` },
    read: 'listDeliveries', write: 'moveDelivery',
    settle(choices) {
      Object.assign(choices['listDeliveries'], { titles: { en: 'Your deliveries', ar: 'شحناتك' }, phrases: ['my deliveries', 'شحناتي'] });
      Object.assign(choices['moveDelivery'], { titles: { en: 'Move a delivery', ar: 'تغيير موعد شحنة' }, phrases: ['move delivery', 'move my delivery'] });
      choices['moveDelivery'].inputs['/path/deliveryId'].prompts = { en: 'Which delivery?', ar: 'أي شحنة؟' };
      choices['moveDelivery'].inputs['/body/newDate'].prompts = { en: 'On which day should it come?', ar: 'في أي يوم؟' };
      choices['listDeliveries'].results['/deliveries/*/routeNotes'].use = 'leave_out';
    },
    say: ['show my deliveries', 'move my delivery', 'DL-1001', '2030-01-20'], looked: /DL-1001/, asked: /2030-01-20/, done: /moved/,
  },
  tools: {
    title: 'Points', connection: { id: 'points', kind: 'mcp', displayName: 'Points', region: 'local', location: `${systems}/points` }, source: { tools: true },
    read: 'get_points', write: 'donate_points',
    settle(choices) {
      // The server says its tool reads. A person says so, or it stays a change.
      Object.assign(choices['get_points'], { access: 'read', risk: 'low', titles: { en: 'Your points', ar: 'نقاطك' }, phrases: ['my points'] });
      Object.assign(choices['donate_points'], { titles: { en: 'Donate points', ar: 'التبرع بالنقاط' }, phrases: ['donate points', 'donate my points'] });
      choices['donate_points'].inputs['/points'].prompts = { en: 'How many points?', ar: 'كم نقطة؟' };
      choices['donate_points'].results = { '/status': { use: 'show', personal: false, name: 'status' }, '/left': { use: 'show', personal: false, name: 'left' } };
    },
    say: ['what are my points', 'donate my points', '50'], looked: /900/, asked: /50/, done: /donated/,
  },
});

/** @param {any} draft what the console sends back: what a person decides, without what the server found */
export const contentOf = ({ title, pack, brand, notices, connection, choices }) => ({ title, pack, brand, notices, connection, choices });

/**
 * A draft with everything settled, tried with made-up answers. Nothing is in force.
 * @param {Ask} person @param {Journey} journey @param {string} pack @returns {Promise<{ readonly at: string, readonly draft: any, readonly version: number }>}
 */
export async function prepareSystem(person, journey, pack) {
  const { read, write } = journey;
  let { draft, version } = await person('/connect/drafts', { title: journey.title, pack });
  const at = `/connect/drafts/${draft.id}`;
  /** @param {(content: any) => void} change */
  const save = async (change) => {
    const content = contentOf(structuredClone(draft));
    change(content);
    const saved = await person(at, { version, content }, 'PUT');
    ({ draft, version } = saved);
    return saved;
  };
  await save((content) => Object.assign(content, { brand: { name: 'Mira', color: '#0b5c8a' }, notices: { en: 'We keep this conversation for 30 days.' }, connection: journey.connection }));
  ({ draft, version } = await person(`${at}/source`, { version, ...journey.source }));
  for (const [name, choice] of Object.entries(draft.choices)) assert.ok(choice.use === false && choice.reviewed === false, `${name} is not used before somebody says so`);
  assert.ok(draft.choices[write].access === 'write' && draft.choices[write].risk !== 'low', 'a change is called one');
  const settled = await save(({ choices }) => {
    journey.settle(choices);
    for (const name of [read, write]) Object.assign(choices[name], { use: true, reviewed: true });
  });
  assert.deepEqual(settled.problems, [], JSON.stringify(settled.problems));
  assert.equal((await person(`${at}/preview`, { operation: read, arguments: {} })).from, 'sample');
  // The conversation as customers will have it, with made-up answers.
  const turns = [...journey.say.map((text) => ({ text })), { confirm: true }];
  const tried = await person(`${at}/sandbox`, { talk: { turns }, locale: 'en' });
  assert.ok(tried.sandbox === true && tried.replies.length === turns.length, JSON.stringify(tried));
  assert.ok(tried.replies.at(-2).asksToConfirm && tried.replies.at(-2).ran.length === 0, `nothing runs before a yes: ${JSON.stringify(tried.replies)}`);
  assert.equal(tried.replies.at(-1).ran.length, 1, JSON.stringify(tried.replies));
  return { at, draft, version };
}

/**
 * From nothing to a system in force. Returns what the second person was shown.
 * @param {{ readonly admin: Ask, readonly second: Ask }} people @param {Journey} journey @param {string} pack
 */
export async function connectSystem({ admin, second }, journey, pack) {
  const { at, draft, version } = await prepareSystem(admin, journey, pack);
  const { change } = await admin(`${at}/changes`, { version, reason: `connect ${journey.title}` });
  const shown = await second(`/changes/${change.id}`);
  // Where customers were served before, nobody can approve rules whose effect on that was not looked at.
  if (shown.effect?.state === 'missing') await second(`/changes/${change.id}/effect`, {});
  await second(`/changes/${change.id}/decision`, { approve: true });
  assert.equal((await admin(`/changes/${change.id}/apply`, {})).change.status, 'applied');
  return { id: draft.id, shown, change };
}

/**
 * The same conversation by a customer, over the public API as the widget has it, up to the confirmed change. Returns the last answer.
 * @param {(path: string, body: unknown) => Promise<any>} customer @param {Journey} journey @param {string} name for the keys of the messages
 */
export async function talkAsCustomer(customer, journey, name) {
  const opened = await customer('/v1/disclosure', { locale: 'en' });
  let count = 0;
  const next = () => ({ sessionId: opened.sessionId, locale: 'en', idempotencyKey: `${name}-${(count += 1)}-${Date.now()}` });
  const replies = [];
  for (const text of journey.say) replies.push(await customer('/v1/chat', { ...next(), input: { kind: 'text', text } }));
  assert.match(replies[0].text, journey.looked, JSON.stringify(replies[0]));
  const question = replies.at(-1);
  assert.equal(question.status, 'needs_confirmation', JSON.stringify(replies));
  assert.match(JSON.stringify(question), journey.asked);
  const button = question.ui.flatMap((/** @type {any} */ { actions = [] }) => actions).find((/** @type {any} */ { kind }) => kind === 'confirm');
  const yes = { ...next(), question: button.value.question, accepted: true };
  const done = await customer('/v1/chat/confirm', yes);
  assert.match(done.text, journey.done, JSON.stringify(done));
  // The same yes again, as after a lost answer: the same answer, and nothing happens twice.
  assert.deepEqual(await customer('/v1/chat/confirm', yes), done);
  return { opened, replies, done };
}
