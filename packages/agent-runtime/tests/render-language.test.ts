/** An answer built without a model speaks the language of the customer in what the engine adds to the values. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, type ActionDef } from '@ameen/kernel';
import { answerActions } from '../src/question.js';
import { reasonOf } from '../src/reasons.js';
import { textOfResult } from '../src/render.js';
import { listed } from '../src/text.js';

const action = { title: { en: 'Orders', ar: 'الطلبات' } } as unknown as ActionDef;

test('yes and no, and the comma between values, are those of the language', () => {
  const result = { items: [{ name: 'A1', gift: true }, { name: 'A2', gift: false }] };
  const [english, arabic] = [textOfResult(action, result, 'en'), textOfResult(action, result, 'ar')];
  assert.match(english, /name A1, gift yes/);
  assert.match(english, /name A2, gift no/);
  assert.match(arabic, /name A1، gift نعم/);
  assert.match(arabic, /name A2، gift لا/);
  assert.deepEqual(['ar', 'ar-AE', 'en', 'en-GB'].map((locale) => listed(['1', '2'], locale)), ['1، 2', '1، 2', '1, 2', '1, 2']);
});

test('the two answers of a card, and why something came to nothing, are in the language', () => {
  const question = { id: 'q1' } as Parameters<typeof answerActions>[0];
  assert.deepEqual(['en', 'ar-AE'].map((locale) => answerActions(question, locale).map(({ label }) => label)), [['Confirm', 'Cancel'], ['تأكيد', 'إلغاء']]);
  for (const code of Object.values(ErrorCodes)) {
    const error = new PlatformError(code).toPublic();
    assert.equal(reasonOf(error, 'en'), error.message);
    assert.match(reasonOf(error, 'ar'), /^[\p{Script=Arabic}\p{M}\s.،]+$/u, code);
  }
});
