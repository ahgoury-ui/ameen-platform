/** What the console does with what is typed and with what the server says, without showing any of it. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessOf, endpointsOf, isReadOnly, screensFor } from '../src/allowed.js';
import { ApiError, createApi } from '../src/api.js';
import type { Action, Json, Row } from '../src/definition.js';
import { afterDialog, contextOf, mayClose, requestOf, startsOf, stepOf } from '../src/form.js';
import { FIELDS, OPERATORS } from '../src/rules.js';
import { SCREENS } from '../src/screens/index.js';
import { ar } from '../src/texts/ar.js';
import { en } from '../src/texts/en.js';
import { differencesOf, shown } from '../src/values.js';
import { inputOf } from '../src/ui/BlockView.js';

const answered = (status: number, body: unknown) => async (): Promise<Response> => new Response(body === undefined ? 'no json' : JSON.stringify(body), { status });

test('a request says it is this page\'s own, holds no token, and puts nothing about a person in an address', async () => {
  const seen: [string, RequestInit][] = [];
  const api = createApi(async (address, init) => {
    seen.push([String(address), init ?? {}]);
    return Response.json({ items: [] });
  });
  await api.call('GET', '/changes', { status: 'pending', cursor: 'a&b' });
  await api.call('POST', '/consent/lookup', { subjectId: 'cust-1' });
  assert.equal(seen[0]?.[0], '/admin/api/changes?status=pending&cursor=a%26b');
  assert.equal(seen[1]?.[0], '/admin/api/consent/lookup');
  for (const [, init] of seen) {
    const headers = new Headers(init.headers);
    assert.deepEqual([headers.get('x-ameen-console'), headers.get('authorization'), init.credentials, init.redirect], ['1', null, 'same-origin', 'error']);
  }
  for (const block of SCREENS.flatMap(({ blocks }) => blocks)) {
    const asked = [...(block.kind === 'list' && block.read.method === 'GET' ? (block.filters ?? []) : []), ...(block.actions ?? []).filter(({ method }) => method === 'GET').flatMap(({ fields }) => fields ?? [])];
    assert.equal(asked.some(({ name }) => ['subjectId', 'sessionId', 'customerId'].includes(name)), false, block.id);
  }
});

test('an answer that is none becomes one kind of error, with the words of the API where it has some', async () => {
  const errorOf = async (send: typeof fetch): Promise<ApiError> => createApi(send).call('GET', '/me').then(() => assert.fail('it was answered'), (error: ApiError) => error);
  const known = await errorOf(answered(409, { error: { code: 'conflict', message: 'x', detail: 'changed since' }, requestId: 'req_1' }));
  assert.deepEqual([known.status, known.code, known.detail, known.requestId], [409, 'conflict', 'changed since', 'req_1']);
  assert.deepEqual([(await errorOf(answered(502, undefined))).code, (await errorOf(async () => Promise.reject(new TypeError('fetch failed')))).code], ['failed', 'network']);
});

test('a file is taken whole with the name the server gives it, and one that breaks off or is refused is none', async () => {
  const seen: [string, RequestInit][] = [];
  const file = (headers: Record<string, string>, body: BodyInit = 'abc') => createApi(async (address, init) => {
    seen.push([String(address), init ?? {}]);
    return new Response(body, { headers });
  }).file('POST', '/evidence/packs', { framework: 'gdpr' });
  const { name, content } = await file({ 'content-disposition': 'attachment; filename="demo-bank-gdpr.tar"' });
  assert.deepEqual([name, await content.text()], ['demo-bank-gdpr.tar', 'abc']);
  const [[address, init] = ['', {}]] = seen;
  assert.deepEqual([address, init.method, init.body, new Headers(init.headers).get('x-ameen-console'), new Headers(init.headers).get('content-type')], ['/admin/api/evidence/packs', 'POST', '{"framework":"gdpr"}', '1', 'application/json']);
  // A name with a way in it, or none, is not taken over.
  for (const headers of [{ 'content-disposition': 'attachment; filename="../x.tar"' }, {}] as Record<string, string>[]) assert.equal((await file(headers)).name, 'file');
  const broken = new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(9)), pull: (controller) => controller.error(new TypeError('terminated')) });
  await assert.rejects(file({}, broken), (error: ApiError) => error instanceof ApiError && error.code === 'network');
  await assert.rejects(createApi(answered(409, { error: { code: 'conflict', detail: 'wait', reason: 'file_being_made' }, requestId: 'req_2' })).file('POST', '/archive', {}), (error: ApiError) => error.status === 409 && error.reason === 'file_being_made' && error.requestId === 'req_2');
});

const action: Action = { id: 'x', method: 'PUT', path: '/things/:id/:part', title: 'a.change', fixed: { version: '$first.version', kind: 'fixed' }, fields: [{ name: 'part', label: 'l.id', kind: 'text' }, { name: 'days', label: 'l.days', kind: 'number', optional: true }, { name: 'roles', label: 'l.roles', kind: 'lines', from: 'roles' }, { name: 'settings', label: 'l.settings', kind: 'json', start: '{}' }, { name: 'on', label: 'l.disabled', kind: 'flag' }] };

test('what was typed becomes what the API takes; what is wrong is said at its field and nothing is sent', () => {
  const context = contextOf({ id: 'a b/../c', roles: ['one', 'two'] }, { version: 3 });
  const typed = startsOf(action.fields ?? [], context);
  assert.deepEqual(typed, { part: '', days: '', roles: 'one\ntwo', settings: '{}', on: '' });
  const wrong = requestOf(action, { ...typed, days: '-1', settings: '[1]' }, context);
  assert.deepEqual(wrong, { mistakes: { part: 'e.required', days: 'e.number', settings: 'e.object' } });
  assert.deepEqual(requestOf(action, { ...typed, settings: '{' }, context), { mistakes: { part: 'e.required', settings: 'e.json' } });
  assert.deepEqual(requestOf(action, { ...typed, part: 'p@q', days: ' 7 ', roles: ' one \n\n', on: 'true' }, context), { path: '/things/a%20b%2F..%2Fc/p@q', input: { version: 3, kind: 'fixed', days: 7, roles: ['one'], settings: {}, on: true } });
});

test('the next page is asked for with the same filter, and an empty filter is not sent', () => {
  const block = SCREENS.find(({ id }) => id === 'conversations')?.blocks[0];
  assert.ok(block?.kind === 'list');
  assert.deepEqual(inputOf(block, { typed: { sessionId: ' ' } }), { limit: 25 });
  assert.deepEqual(inputOf(block, { typed: { sessionId: 's' }, from: 'turn_9' }), { limit: 25, sessionId: 's', before: 'turn_9' });
});

test('differences are found at the end of every way, with what goes and what comes', () => {
  assert.deepEqual(differencesOf({ a: { b: 1 }, c: [1, 2], d: {} }, { a: { b: 2 }, c: [1], d: {}, e: null }), [{ path: 'a.b', now: '1', after: '2' }, { path: 'c[1]', now: '2', after: undefined }, { path: 'e', now: undefined, after: 'null' }]);
  assert.deepEqual([differencesOf(null, null), differencesOf({ a: 1 }, null)], [[], [{ path: 'a', now: '1', after: undefined }]]);
});

test('two ways to a value are never written as one, so no difference is shown as none', () => {
  const pairs: readonly (readonly [Json, Json])[] = [
    [{ 'a.b': 1 }, { a: { b: 1 } }], [{ a: ['x'] }, { a: { 0: 'x' } }], [['x'], { 0: 'x' }], [['x'], { '[0]': 'x' }], [{ a: ['x'] }, { 'a[0]': 'x' }], [{ '': 1 }, 1], [{ '""': 1 }, { '': 1 }],
    [{ 'a\\': { b: 1 } }, { 'a\\.b': 1 }], [{ a: [] }, { a: {} }], [{ a: '1' }, { a: 1 }], [{ a: null }, {}], [{ a: { '': 1 } }, { a: 1 }],
  ];
  for (const [one, other] of pairs) assert.notDeepEqual(differencesOf(one, other), [], `${JSON.stringify(one)} and ${JSON.stringify(other)}`);
});

test('nothing is sent before what is named in the form was read, and a dialog that may bring a key does not go by accident', () => {
  const use: Action = { id: 'use', method: 'POST', path: '/grants/:id/use', title: 'a.useGrant', check: { method: 'GET', path: '/changes/:id', typed: 'changeId' }, fields: [{ name: 'changeId', label: 'l.change', kind: 'text' }] };
  const context = contextOf({ id: 'g' });
  assert.deepEqual(stepOf(use, { changeId: '' }, context, undefined), { at: 'fix', mistakes: { changeId: 'e.required' } });
  assert.deepEqual(stepOf(use, { changeId: 'c/1' }, context, undefined), { at: 'check', path: '/changes/c%2F1' });
  assert.deepEqual(stepOf(use, { changeId: 'c2' }, context, { path: '/changes/c%2F1', answer: {} }), { at: 'check', path: '/changes/c2' });
  assert.deepEqual(stepOf(use, { changeId: 'c2' }, context, { path: '/changes/c2', answer: {} }), { at: 'send', path: '/grants/g/use', input: { changeId: 'c2' } });
  const issue: Action = { id: 'issue', method: 'POST', path: '/keys', title: 'a.issueKey', answer: 'secret' };
  assert.deepEqual((['busy', 'asking', 'answered'] as const).map((stage) => [mayClose(stage, issue, false), mayClose(stage, issue, true), mayClose(stage, use, false)]), [[false, false, false], [true, true, true], [false, true, true]]);
});

test('after anything that was sent the screen is read again, refused or not, so that a form is not sent over the same old version for ever', () => {
  const change: Action = { id: 'change', method: 'PUT', path: '/roles', title: 'a.change' };
  const now = { round: 3, last: undefined };
  assert.equal(afterDialog(now, change, undefined, true).round, 4, 'refused, such as with 409');
  assert.equal(afterDialog(now, change, { ok: true }, true).round, 4);
  assert.deepEqual(afterDialog(now, change, undefined, false), now, 'nothing was sent');
  assert.deepEqual(afterDialog(now, { ...change, method: 'GET' }, { id: 'x' }, true), now, 'it was only looked at');
  assert.deepEqual(afterDialog(now, change, { digest: 'sha-256:x', secret: 's' }, true), { round: 4, last: { digest: 'sha-256:x' } });
});

test('a form that is about something that is there starts with all of it', () => {
  for (const { id, blocks } of SCREENS) for (const block of blocks) {
    const about = [...(block.kind === 'list' ? (block.rowActions ?? []) : []), ...(block.kind === 'facts' ? (block.actions ?? []) : [])];
    for (const one of about) {
      const fields = one.fields ?? [];
      if (one.method !== 'PUT' && !fields.some(({ from }) => from !== undefined)) continue;
      // A file is chosen from the reader's own device, and no page may fill one in: it is the new value.
      for (const { name, from, kind } of fields) assert.ok(name === 'reason' || kind === 'document' || from !== undefined, `${id}/${one.id}: ${name} starts empty although there is a value`);
      if (one.method === 'PUT' && !one.path.endsWith('/switches')) assert.ok(String(one.fixed?.['version']).startsWith('$'), `${id}/${one.id} names no version`);
    }
  }
  const disabled = contextOf({ subject: { kind: 'staff', id: 'gone' }, roles: ['risk'], status: 'disabled', version: 4 });
  const change = SCREENS.flatMap(({ blocks }) => blocks).flatMap((block) => (block.kind === 'list' && block.id === 'people' ? (block.rowActions ?? []) : [])).find((one) => one.id === 'change') as Action;
  assert.deepEqual(requestOf(change, startsOf(change.fields ?? [], disabled), disabled), { path: '/roles', input: { kind: 'staff', subject: 'gone', version: 4, roles: ['risk'], disabled: true } });
  assert.deepEqual((requestOf(change, { ...startsOf(change.fields ?? [], disabled), roles: '' }, disabled) as { input: Row }).input['roles'], [], 'a list that was emptied is sent as empty');
});

test('what is shown follows from what the API asks for each endpoint, and an endpoint nobody named is not there', () => {
  const endpoints = endpointsOf({ paths: { '/admin/api/keys': { get: { 'x-permission': ['keys.read'] }, post: { 'x-permission': ['keys.manage'] } }, '/admin/api/keys/{id}/revoke': { post: { 'x-permission': ['keys.manage'] } }, '/admin/api/held-actions': { get: { 'x-permission': ['audit.read'], description: 'recorded' } } } });
  const seen = (...permissions: string[]) => screensFor(SCREENS, 'tenant', accessOf(endpoints, { permissions }));
  assert.deepEqual(seen(), []);
  const reader = seen('keys.read');
  assert.deepEqual(reader.map(({ id }) => id), ['keys']);
  assert.deepEqual([reader[0]?.blocks[0]?.actions, isReadOnly(reader)], [[], true]);
  const manager = seen('keys.read', 'keys.manage');
  const [block] = manager[0]?.blocks ?? [];
  assert.ok(block?.kind === 'list');
  assert.deepEqual([block.actions?.map(({ id }) => id), block.rowActions?.map(({ id }) => id), isReadOnly(manager)], [['issue'], ['revoke'], false]);
  assert.equal(accessOf(endpoints, { permissions: [] }).isRecorded({ method: 'GET', path: '/held-actions' }), true);
});

test('every text is used, is there in both languages, and says something', () => {
  const root = join(import.meta.dirname, '../src');
  const source = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name) && !name.startsWith('texts')).map((name) => readFileSync(join(root, name), 'utf8')).join('\n');
  // Errors, states, what a workflow waits for and groups are found by the code or the name the server gives. So are the codes of the wizard: tools/tests/connect-console.test.ts.
  // What the editor of rules offers has a text for each: no more of them, and no fewer.
  const offered = { op: OPERATORS, f: Object.keys(FIELDS), per: ['customer', 'session', 'tenant'], cut: ['requests', 'records', 'time', 'purged'] };
  const named = Object.entries(offered).flatMap(([group, names]) => names.map((name) => `q.${group}.${name}`));
  assert.deepEqual(named.filter((key) => !Object.hasOwn(en, key)), []);
  const unused = Object.keys(en).filter((key) => !/^[evgpnkrdw]\./.test(key) && !named.includes(key) && !source.includes(`'${key}'`));
  assert.deepEqual(unused, []);
  assert.deepEqual(Object.keys(ar).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.entries(ar).filter(([key, text]) => text.trim() === '' || (!/[\u0600-\u06ff]/.test(text) && en[key as keyof typeof en] !== text)), []);
});

test('no text of one screen takes the place of another with the same name', () => {
  const root = join(import.meta.dirname, '../src/texts');
  for (const language of ['en', 'ar']) {
    const texts = new Map<string, Set<string>>();
    for (const file of readdirSync(root).filter((name) => name === `${language}.ts` || name.startsWith(`${language}-`))) {
      for (const [, key = '', text = ''] of readFileSync(join(root, file), 'utf8').matchAll(/'([a-z]\.[\w.]+)': '((?:[^'\\]|\\.)*)'/g)) texts.set(key, (texts.get(key) ?? new Set()).add(text));
    }
    assert.deepEqual([...texts].filter(([, given]) => given.size > 1).map(([key]) => key), [], language);
  }
});

/** Relative luminance and contrast as WCAG 2.2 defines them. */
function contrast(one: string, other: string): number {
  const light = (colour: string): number => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((from) => Number.parseInt(colour.slice(from, from + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [light(one), light(other)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

test('colours: text stands out by 4.5 to 1 and edges by 3 to 1, and no way of the reader is written into the page', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8');
  const colours = Object.fromEntries([...css.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value])) as Record<string, string>;
  const pairs: [string, string, number][] = [['ink', 'page', 4.5], ['ink', 'panel', 4.5], ['soft', 'page', 4.5], ['soft', 'panel', 4.5], ['on-accent', 'accent', 4.5], ['on-grave', 'grave', 4.5], ['grave', 'panel', 4.5], ['warn', 'warn-page', 4.5], ['bad', 'bad-page', 4.5], ['bad', 'panel', 4.5], ['ink', 'bad-page', 4.5], ['ink', 'warn-page', 4.5], ['good', 'good-page', 4.5], ['on-side', 'side', 4.5], ['soft-side', 'side', 4.5], ['edge', 'panel', 3], ['edge', 'page', 3], ['focus', 'page', 3], ['focus', 'panel', 3], ['focus-side', 'side', 3]];
  for (const [text, ground, least] of pairs) assert.ok(contrast(colours[text] as string, colours[ground] as string) >= least, `${text} on ${ground}: ${contrast(colours[text] as string, colours[ground] as string).toFixed(2)}`);
  assert.doesNotMatch(css, /(margin|padding|border|inset)-(left|right)|\b(left|right):|float:/);
});

test('no two columns of a list, and no two fields of a form, have one name in either language', () => {
  for (const [language, texts] of Object.entries({ en, ar })) {
    for (const { id, blocks } of SCREENS) {
      for (const block of blocks) {
        const shown = [...(block.kind === 'list' ? [block.columns] : block.kind === 'facts' ? [block.facts] : []), ...[...(block.actions ?? []), ...(block.kind === 'list' ? (block.rowActions ?? []) : [])].map(({ fields }) => fields ?? [])];
        for (const labels of shown.map((some) => some.map(({ label }) => texts[label]))) assert.deepEqual(labels.filter((label, at) => labels.indexOf(label) !== at), [], `${language} ${id} ${block.id}`);
      }
    }
  }
});

test('a share is said as a part of a hundred and a day as a date, in the numerals of the reader', () => {
  assert.deepEqual([shown(0.4567, 'share', 'en', en), shown(1.5, 'share', 'en', en), shown(0, 'share', 'en', en), shown(undefined, 'share', 'en', en)], ['45.7%', '150%', '0%', undefined]);
  assert.equal(shown('2026-12-20', 'day', 'en', en), 'Dec 20, 2026', 'the day that is written, wherever the reader is');
  assert.equal(shown('something else', 'day', 'ar', ar), 'something else');
});

test('a source that was withdrawn and a model that was given up are not one word, and what has no word of its own is said as everywhere', () => {
  for (const texts of [en, ar]) {
    const word = (screen: string, block: string, path: string): string | undefined => {
      const found = SCREENS.find(({ id }) => id === screen)?.blocks.find(({ id }) => id === block);
      const column = found?.kind === 'list' ? found.columns.find((one) => one.path === path) : undefined;
      return column && shown('withdrawn', column.show ?? 'text', 'en', texts);
    };
    assert.equal(word('knowledge', 'sources', 'state'), texts['v.withdrawn']);
    const models = SCREENS.flatMap(({ id, blocks }) => blocks.flatMap((block) => (block.kind === 'list' ? block.columns.filter(({ path }) => path === 'stage').map(({ path }) => word(id, block.id, path)) : [])));
    assert.ok(models.length > 1 && models.every((one) => one === texts['v.stage_withdrawn']), String(models));
    assert.notEqual(texts['v.stage_withdrawn'], texts['v.withdrawn']);
    assert.equal(shown('canary', 'stage', 'en', texts), texts['v.canary']);
  }
});
