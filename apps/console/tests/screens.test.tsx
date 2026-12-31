/** @jsxRuntime automatic */
/** Every screen as it is shown, in both languages: named for whoever cannot see it, and holding text as text whatever the text is. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANGUAGES, type Language } from '../src/App.js';
import { ApiError } from '../src/api.js';
import { get, type Action, type Block, type Column, type Json, type Row } from '../src/definition.js';
import { checkPath, contextOf, startsOf } from '../src/form.js';
import { SCREENS } from '../src/screens/index.js';
import { ActionForm } from '../src/ui/ActionDialog.js';
import { Answer } from '../src/ui/Answer.js';
import { BlockBody } from '../src/ui/BlockView.js';
import { Problem } from '../src/ui/parts.js';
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

const valueOf = ({ show: how }: Column): Json => (how === 'time' ? '2026-01-02T03:04:05.000Z' : how === 'count' ? 7 : how === 'share' ? 0.5 : how === 'day' ? '2026-01-02' : how === 'flag' ? true : how === 'list' ? ['one', EVIL] : how === 'title' ? { en: EVIL } : EVIL);
const answerFor = (block: Block): Json => (block.kind === 'list' ? { [block.items ?? 'items']: [rowFor(block.columns, valueOf)], ...(block.next ? { [block.next.from]: 'further' } : {}) } : block.kind === 'facts' ? rowFor(block.facts, valueOf) : {});
const actionsOf = (block: Block): readonly Action[] => [...(block.actions ?? []), ...(block.kind === 'list' ? (block.rowActions ?? []) : [])];
const nothing = (): void => undefined;
const still = { busy: false, problem: undefined, checked: undefined, onStep: nothing, onCancel: nothing } as const;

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
          const columns = block.kind === 'list' && !(block.actions ?? []).includes(action) ? block.columns : [];
          const form = show(<ActionForm {...still} action={action} columns={columns} context={contextOf(rowFor(columns, valueOf))} />, language);
          assert.deepEqual(unreadable(form), [], `${block.id} ${action.id}`);
          assert.equal(tagsOf(form, 'img').length, 0);
          assert.equal(tagsOf(form, 'input', 'select', 'textarea').length, (action.fields ?? []).filter(({ kind }) => kind !== 'figures').length, 'figures have a test of their own');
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

test('an answer to a sign-in that was no longer open is told as that, in both languages: what happened, that nobody is signed in, and what to do', () => {
  const session = { level: 'tenant', tenantId: 'demo-shop', signIn: ['https://a.example'] } as const;
  const said = (language: 'en' | 'ar', reason: 'stale' | 'failed'): string => /<p class="problem" role="alert">([^<]*)<\/p>/.exec(show(<SignIn texts={LANGUAGES[language].texts} session={session} reason={reason} language={null} />, language))?.[1] ?? '';
  assert.match(said('en', 'stale'), /already been used.*going back.*Nobody is signed in here now.*Start the sign-in again/);
  assert.match(said('ar', 'stale'), /استُخدمت من قبل.*لا أحد مسجَّل الدخول هنا الآن.*ابدأ تسجيل الدخول من جديد/);
  for (const language of ['en', 'ar'] as const) assert.notEqual(said(language, 'stale'), said(language, 'failed'));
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

const CHANGE = { change: { kind: 'identity.host.change', subject: 'host:x', payload: { digest: 'sha-256:abc' }, reason: 'because', maker: { id: 'alice' }, status: 'pending', createdAt: '2026-01-02T03:04:05.000Z' }, content: { current: { host: 'was-there' }, wanted: { host: 'will-be-there' } } };
const HELD = { id: 'h', action: { id: 'orders.cancel_order', riskTier: 'high' }, args: { order: 'DS-20417' }, customerId: '[masked]', createdAt: '2026-01-02T03:04:05.000Z', expiresAt: '2026-01-02T04:04:05.000Z' };
const LEDGER = { damage: { damaged: true, state: { alg: 'sha-256', value: 'the-state' }, lostThrough: 4711, refused: 'the end is lost', verification: { ok: false, findings: [{ code: 'hash_mismatch', sequence: 3 }] } } };
const TENANT = { tenant: { id: 'demo-shop', displayName: 'The shop that goes', packIds: ['generic@1.0.0'], status: 'suspended' }, version: 12 };

const RUN = { run: { id: 'r', decisions: [{ step: 'first', by: 'sara', accepted: true }], approval: { digest: 'sha-256:x', args: { comment: 'the very words' }, action: { id: 'support.submit_feedback', riskTier: 'low' } } } };
const RUN_ROW = { id: 'r', customerId: 'cust-9', workflow: { id: 'x', title: { en: 'Praise for the shop' } } };

/** Written by hand: where something is decided, what is read for it, and what whoever decides must have before their eyes. */
const DECISIONS: readonly (readonly [screen: string, block: string, action: string, read: string | undefined, given: { readonly row?: Row; readonly first?: Json; readonly checked?: Json }, seen: readonly string[]])[] = [
  ['approvals', 'changes', 'decide', '/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['approvals', 'changes', 'apply', '/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['overview', 'waiting', 'decide', '/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['platform-approvals', 'changes', 'decide', '/platform/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['platform-approvals', 'changes', 'apply', '/platform/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['deployment', 'waiting', 'decide', '/platform/changes/:id', { row: { id: 'c' }, first: CHANGE }, ['was-there', 'will-be-there', 'alice', 'because']],
  ['overview', 'held', 'answer', undefined, { row: HELD }, ['orders.cancel_order', 'DS-20417', '[masked]']],
  ['conversations', 'held', 'answer', undefined, { row: HELD }, ['orders.cancel_order', 'DS-20417', '[masked]']],
  ['overview', 'runs-waiting', 'decide', '/workflow-runs/:id', { row: RUN_ROW, first: RUN }, ['the very words', 'support.submit_feedback', 'Praise for the shop', 'cust-9', 'sara']],
  ['workflows', 'runs-waiting', 'decide', '/workflow-runs/:id', { row: RUN_ROW, first: RUN }, ['the very words', 'support.submit_feedback', 'Praise for the shop', 'cust-9', 'sara']],
  ['break-glass', 'grants', 'use', '/changes/:id', { row: { id: 'g', kind: 'identity.host.change', reason: 'nobody else is here' }, checked: CHANGE }, ['was-there', 'will-be-there', 'alice', 'nobody else is here']],
  ['tenants', 'tenants', 'recover', '/platform/tenants/:id/ledger', { row: { id: 'demo-shop' }, first: LEDGER }, ['hash_mismatch', '4711', 'the end is lost', 'the-state']],
  ['tenants', 'tenants', 'erase', '/platform/tenants/:id', { row: { id: 'demo-shop' }, first: TENANT }, ['The shop that goes', 'generic@1.0.0', '12']],
];
const actionAt = (screen: string, id: string, action: string): readonly [Block, Action] => {
  const block = SCREENS.find((one) => one.id === screen)?.blocks.find((one) => one.id === id) as Block;
  return [block, actionsOf(block).find((one) => one.id === action) as Action];
};

test('whoever decides is told when a change can no longer be carried out, and nobody is shown an empty request in place of one that is concealed', () => {
  const [block, action] = actionAt('approvals', 'changes', 'decide');
  const decide = (status: string, more: Row): string => show(<ActionForm {...still} action={action} columns={block.kind === 'list' ? block.columns : []} context={contextOf({ id: 'c' }, { change: { ...CHANGE.change, status }, content: { ...CHANGE.content, ...more } })} />);
  assert.match(decide('pending', { outdated: true }), /role="alert">This can no longer be carried out/);
  assert.match(decide('approved', { outdated: true }), /can no longer be carried out/);
  for (const html of [decide('applied', { outdated: true }), decide('pending', {})]) assert.doesNotMatch(html, /can no longer be carried out/);
  const look: Action = { id: 'look', method: 'GET', path: '/changes/:id', title: 'a.look', answer: 'show' };
  const { subject: _subject, payload: _payload, ...rest } = CHANGE.change;
  const html = show(<Answer action={look} answer={{ change: { ...rest, concealed: true } }} />);
  assert.match(html, /your role may not read it/);
  assert.ok(html.includes('alice') && !html.includes('null'));
});

test('wherever something is decided, all of what it is about is before the eyes of whoever decides', () => {
  for (const [screen, id, name, read, { row, first, checked }, seen] of DECISIONS) {
    const [block, action] = actionAt(screen, id, name);
    const where = `${screen}/${id}/${name}`;
    assert.equal((action.first ?? action.check)?.path, read, where);
    const context = contextOf(row, first);
    const before = { path: checkPath(action, startsOf(action.fields ?? [], context)) ?? '', answer: checked ?? null };
    const html = show(<ActionForm {...still} action={action} columns={block.kind === 'list' ? block.columns : []} context={context} checked={checked === undefined ? undefined : before} />);
    for (const text of seen) assert.ok(html.includes(text), `${where} does not show ${text}`);
    assert.doesNotMatch(html, /<details><summary dir/, `${where}: nothing long is folded away`);
  }
  // What needs a second person or cannot be taken back, and is not in the list above, has at least the row it is about.
  for (const { blocks } of SCREENS) for (const block of blocks) if (block.kind === 'list') for (const action of block.rowActions ?? []) {
    const html = show(<ActionForm {...still} action={action} columns={block.columns} context={contextOf(rowFor(block.columns, ({ path }) => `at-${path}`))} />);
    for (const { path, show: how } of block.columns) if (how !== 'flag') assert.ok(html.includes(`at-${path}`), `${block.id}/${action.id}: ${path}`);
  }
});

test('something that was read first and that nobody said how to show is shown as it is', () => {
  const html = show(<ActionForm {...still} action={{ id: 'x', method: 'POST', path: '/x', title: 'a.apply', first: get('/y') }} columns={[]} context={contextOf({ id: 'r' }, { a: 'nobody thought of this' })} />);
  assert.match(html, /nobody thought of this/);
});

test('what an emergency use is about is shown before it can be sent, and again when another change is named', () => {
  const [, use] = actionAt('break-glass', 'grants', 'use');
  const { texts } = LANGUAGES.en;
  const form = (checked: { readonly path: string; readonly answer: Json } | undefined): string => show(<ActionForm {...still} action={{ ...use, fields: (use.fields ?? []).map((field) => ({ ...field, start: 'change_1' })) }} columns={[]} context={contextOf({ id: 'g' })} checked={checked} />);
  assert.ok(form(undefined).includes(`>${texts['u.lookFirst']}</button>`));
  assert.ok(form({ path: '/changes/change_1', answer: CHANGE }).includes(`>${texts['u.send']}</button>`));
  const other = form({ path: '/changes/change_2', answer: CHANGE });
  assert.ok(other.includes(`>${texts['u.lookFirst']}</button>`) && !other.includes('will-be-there'));
});

test('however much a change takes away, all of it can be seen, and how much goes is said first', () => {
  const look: Action = { id: 'look', method: 'GET', path: '/changes/:id', title: 'a.look', answer: 'show' };
  const current = Object.fromEntries(Array.from({ length: 500 }, (_, n) => [`z${String(n).padStart(3, '0')}`, `goes-${n}`]));
  const wanted = Object.fromEntries(Array.from({ length: 450 }, (_, n) => [`a${String(n).padStart(3, '0')}`, `comes-${n}`]));
  const html = show(<Answer action={look} answer={{ change: CHANGE.change, content: { current, wanted } }} />);
  assert.match(html, /Values that differ: 950\. Taken away: 500\. Added: 450\./);
  assert.match(html, /Later ones<\/button>/);
  for (const n of [0, 250, 499]) assert.ok(html.includes(`goes-${n}&quot;`), `what is there now is whole: ${n}`);
  for (const n of [0, 449]) assert.ok(html.includes(`comes-${n}&quot;`));
});

test('facts can be changed only once they are there; a list that is being read again does nothing; a page without a match says there is more', () => {
  const channel = actionAt('tenant', 'channel', 'web')[0];
  const answer = answerFor(channel);
  const props = { asked: { typed: {} }, onAsk: nothing, onChoose: nothing };
  const buttons = (html: string): string[] => tagsOf(html, 'button');
  for (const loaded of [{ at: 'loading' }, { at: 'failed', problem: new Error('x') }] as const) assert.deepEqual(buttons(show(<BlockBody {...props} block={channel} loaded={loaded} />)), []);
  const ready = buttons(show(<BlockBody {...props} block={channel} loaded={{ at: 'ready', answer }} />));
  assert.deepEqual([ready.length, ready.some((tag) => tag.includes('aria-disabled="true"'))], [2, false]);
  assert.ok(buttons(show(<BlockBody {...props} block={channel} loaded={{ at: 'ready', answer, stale: true }} />)).every((tag) => tag.includes('aria-disabled="true"')));
  const people = actionAt('roles', 'people', 'change')[0];
  const rows = (stale: boolean): string[] => buttons(show(<BlockBody {...props} block={people} loaded={{ at: 'ready', answer: answerFor(people), stale }} />)).filter((tag) => tag.includes('aria-label='));
  assert.deepEqual([rows(false), rows(true)].map((tags) => tags.map((tag) => tag.includes('aria-disabled="true"'))), [[false], [true]]);
  const { texts } = LANGUAGES.en;
  const empty = show(<BlockBody {...props} block={people} loaded={{ at: 'ready', answer: { items: [], cursor: 'further' } }} />);
  assert.ok(empty.includes(texts['u.emptyPage']) && !empty.includes(texts['u.empty']) && empty.includes(texts['u.nextPage']));
});

test('a law clause by clause: its gaps first, an unknown control by its number, and text as text', () => {
  const row = (ref: string, fit: readonly string[], controls: readonly string[]) => ({ ref, subject: EVIL, controls, fit, mark: 'secondary', sources: ['A'], note: EVIL });
  const answer = { framework: { id: 'x', name: 'A law', note: EVIL, sources: { A: { title: 'The text', url: 'https://law.example/', opened: '2026-12-28' } }, rows: [row('Art. 1', ['platform'], ['K01', 'K77']), row('Art. 2', ['not_met', 'customer'], [])] }, controls: [{ id: 'K01', title: 'A ledger', limits: 'Not of everything' }] };
  const action: Action = { id: 'clauses', ...get('/evidence/frameworks/:id'), title: 'a.clauses', answer: 'clauses' };
  for (const language of languages) {
    const { texts } = LANGUAGES[language];
    const html = show(<Answer action={action} answer={answer as unknown as Json} />, language);
    assert.deepEqual(unreadable(html), []);
    assert.equal(tagsOf(html, 'img', 'a').length, 0);
    assert.equal(tagsOf(html, 'table').length, 2);
    assert.ok(html.indexOf('Art. 2') < html.indexOf('Art. 1') && html.lastIndexOf('Art. 2') > html.indexOf('Art. 1'), 'the gap stands first, and in its place');
    for (const said of [texts['v.fit_not_met'], texts['v.mark_secondary'], `${texts['u.limits']}: <span lang="en" dir="ltr">Not of everything</span>`, 'A ledger', 'K77']) assert.ok(html.includes(said), said);
    const none = show(<Answer action={action} answer={{ framework: { rows: [row('Art. 1', ['customer'], [])] } } as unknown as Json} />, language);
    assert.ok(none.includes(texts['u.noGaps']));
  }
});

test('what is written in English is marked as English in the list of laws too, a long note as well', () => {
  const block = SCREENS.find(({ id }) => id === 'evidence')?.blocks.find(({ id }) => id === 'frameworks');
  assert.ok(block?.kind === 'list');
  const note = `A note. ${'It goes on. '.repeat(20)}`;
  const html = show(<BlockBody asked={{ typed: {} }} onAsk={nothing} onChoose={nothing} block={block} loaded={{ at: 'ready', answer: { items: [{ id: 'x', name: 'A law', kind: 'A kind', note }] } }} />, 'ar');
  for (const text of ['A law', 'A kind']) assert.ok(html.includes(`<span lang="en" dir="ltr">${text}</span>`), text);
  assert.match(html, /<summary lang="en" dir="ltr">A note\./);
  assert.match(html, /<pre lang="en" dir="ltr"[^>]*>A note\./);
  assert.deepEqual(unreadable(html), []);
});

test('an archive is offered to whoever the server would give it to, and to nobody else', () => {
  const [, fetch] = actionAt('approvals', 'changes', 'fetch');
  const applied = { id: 'chg_1', kind: 'tenant.archive', status: 'applied' };
  const at = (ms: number): string => new Date(Date.now() + ms).toISOString();
  assert.deepEqual([applied, { ...applied, fetchUntil: at(60_000) }, { ...applied, fetchUntil: at(-1000) }].map((row) => fetch.when?.(row)), [false, true, false]);
});

test('that another file is being made is said in the language of the reader, and not that something was changed', () => {
  for (const language of languages) {
    const { texts } = LANGUAGES[language];
    const html = show(<Problem error={new ApiError(409, 'conflict', 'control plane: another file', 'req_1', 'file_being_made')} />, language);
    assert.ok(html.includes(texts['e.file_being_made']) && html.includes('req_1'));
    assert.ok(!html.includes(texts['e.conflict']) && !html.includes('control plane'));
    assert.ok(show(<Problem error={new ApiError(409, 'conflict', 'why', 'req_1', 'something_new')} />, language).includes(texts['e.conflict']));
  }
});
