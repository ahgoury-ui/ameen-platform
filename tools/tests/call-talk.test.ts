import { test } from 'node:test';
import { callWorld, said } from './call-kit.js';
test('look', async (t) => {
  const w = await callWorld(t);
  const c = w.simulator.call();
  const p = async (x: Promise<any>) => console.log('>>', JSON.stringify(await x, null, 1));
  await p(c.dial()); await p(c.press('1')); await p(c.say('what are your opening hours')); await p(c.say('where is my order DS-20417')); await p(c.press('9'));
  await p(c.press(await w.digitsOf('cust-1'))); await p(c.say('where is my order DS-20417')); await p(c.say('cancel order DS-20417')); await p(c.say('yes')); await p(c.say('cancel order DS-20417'));await p(c.press('1'));
  await p(c.silence()); await p(c.press('0'));await p(c.silence());
  void said;
});
