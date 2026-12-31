/** The digits for a call in the widget: for whom the button is there, what is said before them, and when they are gone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestFailed } from '../src/client.js';
import { Telephone } from '../src/telephone.js';
import { textsFor } from '../src/texts.js';
import { FakeDocument, type FakeElement, asDocument, tick } from './fake-dom.js';

function place(locale = 'en', offer: { readonly number: string } | null = { number: '97145550100' }) {
  const document = new FakeDocument();
  const timers: { readonly ms: number; readonly work: () => void; gone: boolean }[] = [];
  const asked: ((value: { digits: string; seconds: number }) => void)[] = [];
  let refusal: Error | undefined;
  const telephone = new Telephone({
    document: asDocument(document), later: (ms, work) => {
      const timer = { ms, work, gone: false };
      timers.push(timer);
      return () => void (timer.gone = true);
    },
    client: { callCode: () => (refusal ? Promise.reject(refusal) : new Promise((resolve) => void asked.push(resolve))) },
  });
  document.body.append(telephone.element as never);
  const texts = textsFor(locale);
  telephone.begin({ texts, offer: offer ?? undefined });
  const press = async (text: string): Promise<void> => (document.body.button(text).click(), tick());
  return { telephone, texts, timers, asked, press, says: () => document.body.textContent, shown: () => (telephone.element as unknown as FakeElement).attributes.get('data-shown'), refuse: (error: Error) => void (refusal = error) };
}

for (const locale of ['en', 'ar']) {
  test(`${locale}: before the digits stands what they are for; then they are shown for as long as they are good`, async () => {
    const { texts, press, asked, says, timers } = place(locale);
    await press(texts.onTelephone);
    assert.ok(says().includes('+97145550100'));
    assert.equal(asked.length, 0, 'no digits are made before that was read');
    await press(texts.showDigits);
    asked[0]?.({ digits: '12345678', seconds: 300 });
    await tick();
    assert.match(says(), /1234 5678/);
    assert.ok(says().includes(texts.digitsHere));
    assert.equal(timers.at(-1)?.ms, 300_000);
    timers.at(-1)?.work();
    assert.doesNotMatch(says(), /1234/);
    assert.ok(says().includes(texts.digitsOver));
  });
}

test('without a number nothing of it is there; what belongs to an earlier conversation is not shown, and a second press takes the digits away', async () => {
  assert.equal(place('en', null).shown(), 'false');
  const { telephone, texts, press, asked, says, shown } = place();
  await press(texts.onTelephone);
  await press(texts.showDigits);
  telephone.begin(undefined);
  assert.equal(shown(), 'false');
  asked[0]?.({ digits: '12345678', seconds: 300 });
  await tick();
  assert.doesNotMatch(says(), /1234/, 'they came too late');
  telephone.begin({ texts, offer: { number: '1555' } });
  await press(texts.onTelephone);
  await press(texts.showDigits);
  asked[1]?.({ digits: '87654321', seconds: 300 });
  await tick();
  assert.match(says(), /8765 4321/);
  await press(texts.onTelephone);
  assert.doesNotMatch(says(), /8765/);
});

test('a refusal is told in the words of the server', async () => {
  const { texts, press, says, refuse } = place();
  refuse(new RequestFailed({ code: 'not_found', message: 'There is nothing here.', retryable: false }));
  await press(texts.onTelephone);
  await press(texts.showDigits);
  assert.match(says(), /There is nothing here\./);
});
