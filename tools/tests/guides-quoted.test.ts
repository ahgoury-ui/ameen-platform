/** What the guides for buyers and authors quote, run and point to is there: a block that names a file stands in it, a command exists, a link leads somewhere. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { GUIDES, blocksOf, commandsOf, guide, isQuoted, pathOf } from './guide-kit.js';
import { repoRoot } from './helpers.js';

const scripts = Object.keys((JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { readonly scripts: Record<string, string> }).scripts);
const anchorOf = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchorsOf = (file: string): readonly string[] => [...readFileSync(file, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map((found) => anchorOf(found[1] ?? ''));

for (const name of GUIDES) {
  const text = guide(name);
  test(`${name}: what it quotes of a file stands in that file`, () => {
    for (const { file, text: quoted } of blocksOf(text)) if (file) assert.ok(isQuoted(quoted, file), `${file} does not hold\n${quoted}`);
  });
  test(`${name}: its commands exist`, () => {
    for (const command of commandsOf(text)) {
      const script = /\bnpm run ([\w:-]+)/.exec(command)?.[1];
      if (script) assert.ok(scripts.includes(script), command);
      for (const [file] of command.matchAll(/(?:tools|docs|deploy)\/[\w./-]+\.(?:mjs|ts|sh|yaml|yml)/g)) assert.ok(existsSync(join(repoRoot, file)), command);
    }
    for (const [, script] of text.matchAll(/npm run ([\w:-]+)/g)) assert.ok(scripts.includes(script ?? ''), script);
  });
  test(`${name}: its links lead somewhere`, () => {
    for (const [, target = ''] of text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target)) continue;
      const [path = '', anchor] = target.split('#');
      const file = path === '' ? pathOf(name) : join(dirname(pathOf(name)), path);
      assert.ok(existsSync(file), target);
      if (anchor) assert.ok(anchorsOf(file).includes(anchor), target);
    }
  });
}

test('the settings that the guide of the editions names are settings of the platform', () => {
  const described = ['kernel', 'keys', 'server', 'deploy', 'clouds', 'signing'].map((name) => readFileSync(join(repoRoot, `docs/guides/${name}.md`), 'utf8')).join('\n') + readFileSync(join(repoRoot, 'deploy/terraform/gcp/variables.tf'), 'utf8');
  const named = [...guide('editions').matchAll(/`([A-Z][A-Z_]{4,}|[a-z]+_[a-z_]+)`/g)].map((found) => found[1] ?? '');
  assert.ok(named.length > 3);
  for (const name of named) assert.ok(described.includes(name) || readFileSync(join(repoRoot, 'docs/guides/model-gateway.md'), 'utf8').includes(name), name);
});

/** What the operator's settings name: the row of the guide that tells who is spoken to, or nothing where nobody is. */
const SPOKEN_TO: Readonly<Record<string, string | undefined>> = {
  outbound: 'your own systems', tokenServices: 'the token service', secretStores: 'the store of secrets', platformIssuers: 'and of the operator', knowledge: 'the pages that are named',
  whatsappApi: 'the provider of [WhatsApp]', speech: 'a speech provider', signUp: 'a mail service',
  tenantSecretPrefixes: undefined, reservedHosts: undefined, consoleHost: undefined, apiKeyPeppers: undefined, requiredConsent: undefined, invoicesKeptMonths: undefined,
};
test('whoever a setting of the operator lets the platform speak to stands in the list of what leaves the place', () => {
  const settings = /only\(value, 'the file', \[([^\]]+)\]/.exec(readFileSync(join(repoRoot, 'packages/server/src/settings.ts'), 'utf8'))?.[1] ?? '';
  const names = [...settings.matchAll(/'(\w+)'/g)].map((found) => found[1] ?? '');
  assert.deepEqual(names.toSorted(), Object.keys(SPOKEN_TO).toSorted(), 'a new setting: does the platform speak to somebody by it?');
  const section = guide('editions').split('What leaves the place')[1]?.split('\n## ')[0] ?? '';
  for (const row of Object.values(SPOKEN_TO)) if (row) assert.ok(section.split('\n').some((line) => line.startsWith('|') && line.includes(row)), row);
});
