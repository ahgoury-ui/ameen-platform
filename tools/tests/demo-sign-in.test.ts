/** The demo's sign-in page asks for no password, so it sends people nowhere but to the demo's own consoles, and a code works once. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import { createStaffPages } from '../lib/demo-sign-in.mjs';
import { CLIENT, CONSOLE_HOST } from '../lib/demo-staff.mjs';

const VERIFIER = 'v'.repeat(43);
const pages = createStaffPages({ token: (tenant: string, id: string) => `${tenant}/${id}`, tokenInside: (tenant: string, id: string) => `operator:${tenant}/${id}` } as never, ['demo-shop'], (_title, body) => body);
const asked = (changes: Record<string, string> = {}) => new URLSearchParams({ client_id: CLIENT, response_type: 'code', code_challenge_method: 'S256', state: 's', nonce: 'n', code_challenge: cryptoRegistry.hash('sha-256', VERIFIER).value, redirect_uri: 'http://demo-shop.localhost:8080/admin/session/callback', ...changes });
const statusOf = (changes: Record<string, string>, operator = false): number => pages.choose(asked(changes), operator).status;

test('only the consoles of the demo may ask', () => {
  assert.equal(statusOf({}), 200);
  for (const redirect_uri of ['https://evil.example/admin/session/callback', 'http://demo-shop.localhost.evil.example/admin/session/callback', 'http://demo-shop.localhost:8080/elsewhere', 'http://demo-shop.localhost:8080/admin/session/callback?x=1', 'http://demo-bank.localhost:8080/admin/session/callback', 'javascript:alert(1)', '']) assert.equal(statusOf({ redirect_uri }), 400, redirect_uri);
  for (const change of [{ client_id: 'other' }, { response_type: 'token' }, { code_challenge_method: 'plain' }, { code_challenge: '' }, { state: '' }]) assert.equal(statusOf(change as unknown as Record<string, string>), 400, JSON.stringify(change));
  const platform = { redirect_uri: `http://${CONSOLE_HOST}:8080/admin/session/callback` };
  assert.deepEqual([statusOf(platform), statusOf(platform, true)], [400, 200], 'the platform\'s console is for its operators');
  assert.doesNotMatch(pages.choose(asked({ state: '"><script>' }), false).text, /<script>/);
});

test('a code is exchanged once, by the one who asked for it', () => {
  const codeFor = (who: string): string => {
    const { status, location } = pages.chosen(new URLSearchParams([...asked(), ['who', who]]), false);
    return status === 303 ? (new URL(location ?? '').searchParams.get('code') ?? '') : '';
  };
  assert.equal(codeFor('nobody'), '');
  const [person = ''] = [...pages.choose(asked(), false).text.matchAll(/value="([a-z-]+)">[a-z-]+<\/button>/g)].map((match) => match[1] ?? '');
  const exchange = (code: string, changes: Record<string, string> = {}): number => pages.exchange(new URLSearchParams({ client_id: CLIENT, redirect_uri: asked().get('redirect_uri') ?? '', code, code_verifier: VERIFIER, ...changes })).status;
  const code = codeFor(person);
  assert.deepEqual([exchange(code), exchange(code)], [200, 400]);
  for (const change of [{ code_verifier: 'w'.repeat(43) }, { redirect_uri: 'http://demo-shop.localhost:9/admin/session/callback' }, { client_id: 'other' }]) assert.equal(exchange(codeFor(person), change as unknown as Record<string, string>), 400, JSON.stringify(change));
});
