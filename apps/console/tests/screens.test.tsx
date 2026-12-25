/** @jsxRuntime automatic */
/** Every screen as it is shown, in both languages: named for whoever cannot see it, and holding text as text whatever the text is. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, type Language } from '../src/App.js';
import type { Action, Block, Column, Json, Row } from '../src/definition.js';
import { contextOf } from '../src/form.js';
import { SCREENS } from '../src/screens/index.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { Answer } from '../src/ui/Answer.js';
import { BlockBody } from '../src/ui/BlockView.js';
import { Shell } from '../src/ui/Shell.js';
import { SignIn } from '../src/ui/SignIn.js';
import { show, tagsOf, unreadable } from './helpers.js';

const EVIL = '<img src=x onerror=alert(1)>"\'';
const languages = Object.keys(LANGUAGES) as Language[];

/** A row with something at the end of every way the columns name. */
function rowFor(columns: readonly Column[], value: (column: Column) => Json): Row {
  const row: Record<string, Json> = { id: 'the-id' };
  for (const column of columns) {
    let place = row;
    const names = column.path.split('.');
    for (const name of names.slice(0, -1)) place = (place[name] = typeof place[name] === 'object' ? place[name] : {}) as Record<string, Json>;
    place[names.at(-1) as string] = value(column);
  }
  return row;
}

const valueOf = ({ show: how }: Column): Json => (how === 'time' ? '2026-01-02T03:04:05.000Z' : how === 'count' ? 7 : how === 'flag' ? true : how === 'list' ? ['one', EVIL] : how === 'title' ? { en: EVIL } : EVIL);
const answerFor = (block: Block): Json => (block.kind === 'list' ? { [block.items ?? 'items']: [rowFor(block.columns, valueOf)], ...(block.next ? { [block.next.from]: 'further' } : {}) } : block.kind === 'facts' ? rowFor(block.facts, valueOf) : {});
const actionsOf = (block: Block): readonly Action[] => [...(block.actions ?? []), ...(block.kind === 'list' ? (block.rowActions ?? []) : [])];
const nothing = (): void => undefined;

for (const language of languages) {
  const { texts } = LANGUAGES[language];
  for (const screen of SCREENS) {
    test(`${screen.level} ${screen.id}, ${language}`, () => {
      for (const block of screen.blocks) {
        const props = { block, asked: { typed: {}, from: 'here' }, onAsk: nothing, onChoose: nothing };
        const full = show(<BlockBody {...props} loaded={{ at: 'ready', answer: answerFor(block) }} />, language);
        assert.deepEqual(unreadable(full), [], block.id);
        assert.ok(full.includes(`>${texts[block.title]}</h2>`));
        assert.equal(tagsOf(full, 'img').length, 0, 'what the server says is text');
        assert.doesNotMatch(full, /undefined|\[object Object\]|NaN|>[a-z]\.[A-Za-z]+</);
        for (const column of block.kind === 'list' ? block.columns : block.kind === 'facts' ? block.facts : []) assert.ok(full.includes(texts[column.label]), column.label);
        for (const loaded of [{ at: 'loading' }, { at: 'failed', problem: new Error('x') }, { at: 'ready', answer: {} }] as const) assert.deepEqual(unreadable(show(<BlockBody {...props} loaded={loaded} />, language)), []);
        for (const action of actionsOf(block)) {
          const form = show(<ActionForm action={action} context={contextOf(rowFor(block.kind === 'list' ? block.columns : [], valueOf))} busy={false} problem={undefined} onSend={nothing} onCancel={nothing} />, language);
          assert.deepEqual(unreadable(form), [], `${block.id} ${action.id}`);
          assert.equal(tagsOf(form, 'img').length, 0);
          assert.equal(tagsOf(form, 'input', 'select', 'textarea').length, action.fields?.length ?? 0);
        }
      }
    });
  }
}

test('the frame around the screens: one heading, a way past the menu, the place in the menu, and read only said in words', () => {
  const session = { level: 'tenant', tenantId: 'demo-shop', displayName: 'The shop', signIn: [] } as const;
  const me = { id: 'demo-auditor', tenantId: 'demo-shop', roles: ['auditor'], permissions: [] };
  const screens = SCREENS.filter(({ id }) => id === 'usage' || id === 'keys');
  const frame = (which: typeof screens) => show(<Shell texts={LANGUAGES.en.texts} session={session} me={me} screens={which} said="" language={null} initial="#/usage" onMove={nothing} onSignOut={nothing} />);
  const html = frame(screens);
  assert.deepEqual(unreadable(html), []);
  assert.equal(tagsOf(html, 'h1').length, 1);
  assert.match(html, /^<div class="shell"><a class="skip" href="#main">/);
  assert.match(html, /<a href="#\/usage" aria-current="page">Usage<\/a>/);
  assert.match(html, /<p role="status" class="said"><\/p>/);
  assert.doesNotMatch(html, /Read only/, 'keys can be issued on one of them');
  assert.match(frame(screens.filter(({ id }) => id === 'usage')), /Read only/);
  assert.match(frame([]), /nothing here for your role/);
});

test('the way in names the issuers, says why one is here again, and asks for no password', () => {
  const session = { level: 'platform', signIn: ['https://a.example', 'https://b.example/x?y=1&z=2'] } as const;
  const html = show(<SignIn texts={LANGUAGES.en.texts} session={session} reason="failed" language={null} />);
  assert.match(html, /href="\/admin\/session\/start\?issuer=https%3A%2F%2Fb\.example%2Fx%3Fy%3D1%26z%3D2"/);
  assert.match(html, /role="alert"/);
  assert.equal(tagsOf(html, 'input').length, 0);
  assert.match(show(<SignIn texts={LANGUAGES.en.texts} session={{ ...session, signIn: [] }} reason={undefined} language={null} />), /No sign-in for staff/);
});

test('whoever decides sees what would be different, part by part, and what they may not see is said', () => {
  const look: Action = { id: 'look', method: 'GET', path: '/changes/:id', title: 'a.look', answer: 'show' };
  const change = { kind: 'action.connector.activate', subject: 'connector:x', payload: { digest: 'sha-256:abc' }, reason: EVIL, maker: { id: 'alice' }, status: 'pending', createdAt: '2026-01-02T03:04:05.000Z' };
  const one = show(<Answer action={look} answer={{ change, content: { current: { location: 'https://old.example', same: 1 }, wanted: { location: 'https://new.example', same: 1 } } }} />);
  assert.ok(one.includes('https://old.example') && one.includes('https://new.example') && one.includes('alice'));
  assert.equal(one.match(/<tr>/g)?.length, 2, 'one line for the names and one for what differs');
  assert.equal(tagsOf(one, 'img').length, 0);
  const many = show(<Answer action={look} answer={{ change, content: { parts: [{ part: 'roles' }, { part: 'channel', current: { a: 1 }, wanted: { a: 2 } }] } }} />);
  assert.match(many, /You do not see the content of this part/);
  assert.deepEqual(unreadable(`<h2></h2>${one}`).concat(unreadable(`<h2></h2>${many}`)), []);
  assert.match(show(<Answer action={{ ...look, method: 'POST', answer: 'secret' }} answer={{ secret: 'amk1.x', key: {} }} />), /shown this once.*amk1\.x/s);
});
