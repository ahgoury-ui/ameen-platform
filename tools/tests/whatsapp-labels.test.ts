/** Documents that are only for some customers, on WhatsApp: whoever signed in there reads what they read on the web, and the telephone alone reads none of it. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOUR, SHOP, lines, said } from './whatsapp-kit.js';

test('a document for members is read by a member who is signed in on the line, and not before, not by somebody else, and not once that has ended', async (t) => {
  const groups: { now: string[] } = { now: ['members'] };
  const world = await lines(t, { inToken: () => ({ groups: groups.now }) });
  const { enter, later, ok, simulator, twoPeople, write } = world;
  await ok(SHOP, 'demo-business', '/knowledge/sources', { body: { source: 'evenings', title: 'Evenings', name: 'evenings.md', content: 'Evening tastings in the cellar begin from six.', labels: ['members'] } });
  await twoPeople(SHOP, 'demo-business', 'demo-risk', '/knowledge/sources/evenings/changes', {});
  for (const end = Date.now() + 30_000; (await ok(SHOP, 'demo-auditor', '/knowledge/sources/evenings')).source.state !== 'in_use'; await new Promise((resolve) => setTimeout(resolve, 50))) assert.ok(Date.now() < end, 'it is in use');
  const phone = simulator.phone('971500000001');
  const asks = async (): Promise<string> => said(await write(phone, 'When do the evening tastings in the cellar begin?'));
  const seen = /from six/;

  assert.doesNotMatch(await asks(), seen, 'a telephone is nobody');
  await enter(phone, 'cust-1');
  assert.match(await asks(), seen, 'a member, as on the web');
  await write(phone, 'sign out');
  assert.doesNotMatch(await asks(), seen, 'signed out');

  await enter(phone, 'cust-1');
  assert.match(await asks(), seen);
  await later(HOUR);
  assert.doesNotMatch(await asks(), seen, 'the hour is over');

  groups.now = [];
  await enter(phone, 'cust-2');
  assert.doesNotMatch(await asks(), seen, 'signed in, and no member');
});
