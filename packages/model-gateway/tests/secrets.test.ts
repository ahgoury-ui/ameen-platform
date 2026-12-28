/** Secret references: each store's sign-in and read, who may use what, how long a value is kept, and that it goes nowhere else. */
import { ErrorCodes, SecretValue, platformScope, tenantScope, withTenant, type SecretRef } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { awsSecretsManagerSecrets, azureKeyVaultSecrets, createSecrets, envSecrets, fileSecrets, googleSecretManagerSecrets, vaultSecrets, type RemoteOptions, type SecretAdapter, type Secrets } from '../src/index.js';
import { signedHeaders } from '../src/secrets/sigv4.js';
import { KEY, ManualTime, Net, SHOP, json, refuses, tenantOf, world, type Answer, type Sent } from './fakes.js';

const ENV = { APP_TOKEN: 'local-token', ROLE_SECRET: 'local-secret', AWS_ID: 'AKIDEXAMPLE', AWS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
interface Store {
  readonly secrets: Secrets;
  readonly net: Net;
  readonly time: ManualTime;
  get(ref: string): Promise<string>;
}
function store(make: (options: RemoteOptions) => SecretAdapter, answer: Answer, options: { keepMs?: number } = {}): Store {
  const [net, time] = [new Net(answer), new ManualTime()];
  const secrets = createSecrets({ adapters: [envSecrets(ENV), make({ fetcher: net.fetcher, clock: time.clock, wait: time.wait })], clock: time.clock, ...options });
  return { secrets, net, time, get: async (ref) => (await secrets.resolve(platformScope(), ref as SecretRef)).reveal() };
}
const at = ({ url }: Sent, start: string): boolean => url.startsWith(start);

test('azure: signs in as the machine, then reads; both are kept for a while, and a refused value is read again', async () => {
  let value = 'first';
  const s = store((o) => azureKeyVaultSecrets({ ...o, vaults: ['demo-vault'], signIn: { kind: 'managed-identity', clientId: 'id-1' } }), (sent) => (at(sent, 'http://169.254') ? json({ access_token: 'aad', expires_in: '3600' }) : json({ value })));
  assert.equal(await s.get('azure-kv:demo-vault/model-key'), 'first');
  assert.equal(s.net.sent[0]?.url, 'http://169.254.169.254/metadata/identity/oauth2/token?api-version=2019-08-01&resource=https%3A%2F%2Fvault.azure.net&client_id=id-1');
  assert.equal(s.net.sent[0]?.init.headers['metadata'], 'true');
  assert.equal(s.net.sent[1]?.url, 'https://demo-vault.vault.azure.net/secrets/model-key?api-version=7.4');
  assert.equal(s.net.sent[1]?.init.headers['authorization'], 'Bearer aad');
  value = 'second';
  assert.equal(await s.get('azure-kv:demo-vault/model-key'), 'first');
  s.secrets.forget('azure-kv:demo-vault/model-key');
  assert.equal(await s.get('azure-kv:demo-vault/model-key'), 'second');
  value = 'third';
  s.time.clock.advance(300_000);
  assert.equal(await s.get('azure-kv:demo-vault/model-key'), 'third', 'a kept value ends by itself');
  assert.equal(s.net.sent.filter((sent) => at(sent, 'http://169.254')).length, 1);
  s.time.clock.advance(3_300_000);
  await s.get('azure-kv:demo-vault/model-key');
  assert.equal(s.net.sent.filter((sent) => at(sent, 'http://169.254')).length, 2, 'the sign-in is renewed before it ends');
  await refuses(s.get('azure-kv:other-vault/model-key'), ErrorCodes.CREDENTIAL_MISSING, 'secret_reference_refused');
});

test('azure: exchanges a token of the orchestrator', async () => {
  const s = store((o) => azureKeyVaultSecrets({ ...o, vaults: ['demo-vault'], signIn: { kind: 'workload-identity', clientId: 'c', directoryId: 'd', tokenRef: 'env:APP_TOKEN' } }), (sent) => (at(sent, 'https://login') ? json({ access_token: 'aad', expires_in: 3600 }) : json({ value: 'v' })));
  assert.equal(await s.get('azure-kv:demo-vault/a/0123abc'), 'v');
  assert.equal(s.net.sent[0]?.url, 'https://login.microsoftonline.com/d/oauth2/v2.0/token');
  assert.equal(new URLSearchParams(s.net.sent[0]?.init.body).get('client_assertion'), 'local-token');
  assert.equal(s.net.sent[1]?.url, 'https://demo-vault.vault.azure.net/secrets/a/0123abc?api-version=7.4');
});

test('google: the account of the machine, and a federated token exchanged for one of a service account', async () => {
  const payload = { payload: { data: Buffer.from('gv').toString('base64') } };
  const machine = store((o) => googleSecretManagerSecrets({ ...o, projects: ['demo-project'], signIn: { kind: 'metadata' } }), (sent) => (at(sent, 'http://metadata') ? json({ access_token: 'g', expires_in: 3599 }) : json(payload)));
  assert.equal(await machine.get('gcp-sm:demo-project/key'), 'gv');
  assert.deepEqual(machine.net.sent.map(({ url }) => url), ['http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', 'https://secretmanager.googleapis.com/v1/projects/demo-project/secrets/key/versions/latest:access']);
  assert.equal(machine.net.sent[0]?.init.headers['metadata-flavor'], 'Google');
  await refuses(machine.get('gcp-sm:other-project/key'), ErrorCodes.CREDENTIAL_MISSING);
  const answers = [json({ access_token: 'fed', expires_in: 3600 }), json({ accessToken: 'sa', expireTime: '2026-12-24T09:00:00Z' }), json(payload)];
  const federated = store((o) => googleSecretManagerSecrets({ ...o, projects: ['demo-project'], signIn: { kind: 'workload-identity-federation', audience: '//iam/x', tokenRef: 'env:APP_TOKEN', serviceAccount: 'r@demo-project.example' } }), (_sent, index) => answers[index] as Response);
  assert.equal(await federated.get('gcp-sm:demo-project/key/3'), 'gv');
  assert.equal(federated.net.bodies()[0]?.['subjectToken'], 'local-token');
  assert.deepEqual(federated.net.sent.slice(1).map(({ init }) => init.headers['authorization']), ['Bearer fed', 'Bearer sa']);
});

test('vault: a token or an app role, a field of a secret, and one new sign-in when the store refuses', async () => {
  const secret = json({ data: { data: { key: 'vv', other: 'no' } } });
  const token = store((o) => vaultSecrets({ ...o, url: 'https://vault.example', namespace: 'ns', signIn: { kind: 'token', tokenRef: 'env:APP_TOKEN' } }), () => secret.clone());
  assert.equal(await token.get('vault:kv/models/near#key'), 'vv');
  assert.equal(token.net.sent[0]?.url, 'https://vault.example/v1/kv/data/models/near');
  assert.deepEqual(token.net.sent[0]?.init.headers, { 'x-vault-namespace': 'ns', 'x-vault-token': 'local-token' });
  await refuses(token.get('vault:kv/models/near#missing'), ErrorCodes.CREDENTIAL_MISSING, 'secret_empty');
  await refuses(token.get('vault:kv/models/near#constructor'), ErrorCodes.CREDENTIAL_MISSING, 'secret_empty');
  await refuses(token.get('vault:kv/../sys/x#key'), ErrorCodes.CREDENTIAL_MISSING, 'secret_reference_refused');
  const answers = [json({ auth: { client_token: 't1', lease_duration: 600 } }), json({}, 403), json({ auth: { client_token: 't2', lease_duration: 600 } }), secret.clone()];
  const role = store((o) => vaultSecrets({ ...o, url: 'https://vault.example', signIn: { kind: 'approle', roleId: 'r', secretIdRef: 'env:ROLE_SECRET' } }), (_sent, index) => answers[index] as Response);
  assert.equal(await role.get('vault:kv/a#key'), 'vv');
  assert.deepEqual(role.net.bodies()[0], { role_id: 'r', secret_id: 'local-secret' });
  assert.equal(role.net.sent[3]?.init.headers['x-vault-token'], 't2');
});

test('aws: version 4 signatures match the published examples', () => {
  const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: new SecretValue('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY') };
  const common = { method: 'GET', body: '', region: 'us-east-1', credentials, nowMs: Date.parse('2015-08-30T12:36:00Z') };
  const vanilla = signedHeaders({ ...common, url: 'https://example.amazonaws.com/', headers: {}, service: 'service' });
  assert.match(vanilla['authorization'] as string, /Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31$/);
  const listed = signedHeaders({ ...common, url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, service: 'iam' });
  assert.equal(listed['authorization'], 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
});

test('aws: keys from references, from a container, and from the role of the machine', async () => {
  const keys = { AccessKeyId: 'ASIA', SecretAccessKey: 's'.repeat(40), Token: 'session', Expiration: '2026-12-24T14:00:00Z' };
  const fixed = store((o) => awsSecretsManagerSecrets({ ...o, region: 'eu-west-1', signIn: { kind: 'static', accessKeyIdRef: 'env:AWS_ID', secretAccessKeyRef: 'env:AWS_KEY' } }), () => json({ SecretString: '{"key":"av"}' }));
  assert.equal(await fixed.get('aws-sm:models/near#key'), 'av');
  assert.equal(await fixed.get('aws-sm:models/near'), '{"key":"av"}');
  assert.equal(fixed.net.sent[0]?.url, 'https://secretsmanager.eu-west-1.amazonaws.com/');
  assert.equal(fixed.net.sent[0]?.init.headers['x-amz-target'], 'secretsmanager.GetSecretValue');
  assert.match(fixed.net.sent[0]?.init.headers['authorization'] ?? '', /Credential=AKIDEXAMPLE\/20261224\/eu-west-1\/secretsmanager\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, /);
  assert.doesNotMatch(fixed.net.wire(), /wJalrXUtnFEMI/);
  await refuses(fixed.get('aws-sm:models/near#nothing'), ErrorCodes.CREDENTIAL_MISSING, 'secret_field_not_found');
  const container = store((o) => awsSecretsManagerSecrets({ ...o, region: 'eu-west-1', signIn: { kind: 'container', url: 'http://169.254.170.23/v1/credentials', tokenRef: 'env:APP_TOKEN' } }), (sent) => (at(sent, 'http://169') ? json(keys) : json({ SecretString: 'av' })));
  assert.equal(await container.get('aws-sm:a'), 'av');
  assert.equal(container.net.sent[0]?.init.headers['authorization'], 'local-token');
  assert.equal(container.net.sent[1]?.init.headers['x-amz-security-token'], 'session');
  const answers = [new Response('imds'), new Response('role-1'), json(keys), json({ SecretString: 'av' })];
  const instance = store((o) => awsSecretsManagerSecrets({ ...o, region: 'eu-west-1', signIn: { kind: 'instance' } }), (_sent, index) => answers[index] as Response);
  assert.equal(await instance.get('aws-sm:a'), 'av');
  assert.deepEqual(instance.net.sent.map(({ url, init }) => [init.method, new URL(url).pathname]), [['PUT', '/latest/api/token'], ['GET', '/latest/meta-data/iam/security-credentials/'], ['GET', '/latest/meta-data/iam/security-credentials/role-1'], ['POST', '/']]);
  assert.equal(instance.net.sent[2]?.init.headers['x-aws-ec2-metadata-token'], 'imds');
  assert.throws(() => awsSecretsManagerSecrets({ fetcher: container.net.fetcher, clock: container.time.clock, wait: container.time.wait, region: 'eu-west-1', signIn: { kind: 'container', url: 'http://evil.example/' } }));
});

test('this machine: variables and files below one directory', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ameen-secrets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'in'));
  writeFileSync(join(root, 'in', 'key'), 'file-value\n');
  writeFileSync(join(root, 'outside'), 'no');
  const secrets = createSecrets({ adapters: [envSecrets(ENV), fileSecrets({ directory: join(root, 'in') })] });
  const get = async (ref: SecretRef): Promise<string> => (await secrets.resolve(platformScope(), ref)).reveal();
  assert.equal(await get('file:key'), 'file-value');
  assert.equal(await get('env:APP_TOKEN'), 'local-token');
  writeFileSync(join(root, 'in', 'key'), 'rotated');
  assert.equal(await get('file:key'), 'rotated');
  for (const ref of ['file:../outside', `file:${join(root, 'outside')}`, 'file:.', 'file:none', 'env:NONE', 'env:constructor'] as SecretRef[]) await refuses(get(ref), ErrorCodes.CREDENTIAL_MISSING);
  await refuses(get('azure-kv:a/b'), ErrorCodes.VALIDATION_FAILED);
});

test('files as Kubernetes mounts them are read: they lie in a directory whose name begins with two dots, and a link leads there', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ameen-secrets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mounted = join(root, 'mounted');
  mkdirSync(join(mounted, '..2026_12_28_06_52_49.1'), { recursive: true });
  writeFileSync(join(mounted, '..2026_12_28_06_52_49.1', 'key'), 'from the cluster');
  writeFileSync(join(root, 'outside'), 'no');
  // A junction, because Windows asks for a right to make any other link.
  symlinkSync(join(mounted, '..2026_12_28_06_52_49.1'), join(mounted, '..data'), 'junction');
  symlinkSync(root, join(mounted, 'way-out'), 'junction');
  const secrets = createSecrets({ adapters: [fileSecrets({ directory: mounted })] });
  const get = async (ref: SecretRef): Promise<string> => (await secrets.resolve(platformScope(), ref)).reveal();
  assert.equal(await get('file:..data/key'), 'from the cluster');
  for (const ref of ['file:way-out/outside', 'file:way-out', 'file:../outside', 'file:..'] as SecretRef[]) await refuses(get(ref), ErrorCodes.CREDENTIAL_MISSING);
});

test('a tenant reaches only what lies under its own prefix', async () => {
  const seen: string[] = [];
  const adapter: SecretAdapter = { scheme: 'vault', local: false, read: async (locator) => { seen.push(locator); return new SecretValue('v'); } };
  const secrets = createSecrets({ adapters: [adapter, envSecrets(ENV)], tenantPrefixes: { vault: 'kv/tenants/{tenant}/' } });
  const get = (ref: string): Promise<SecretValue> => withTenant(tenantOf(SHOP), () => secrets.resolve(tenantScope(SHOP), ref as SecretRef));
  assert.equal((await get(`vault:kv/tenants/${SHOP}/crm#key`)).reveal(), 'v');
  await secrets.resolve(platformScope(), 'vault:kv/platform#key');
  for (const ref of ['vault:kv/platform#key', 'vault:kv/tenants/demo-hotel/crm#key', `vault:kv/tenants/${SHOP}-2/crm#key`, `vault:kv/tenants/${SHOP}/../demo-hotel/crm#key`, `vault:kv/tenants/${SHOP}/%2e%2e/x#key`, 'env:APP_TOKEN']) {
    await refuses(get(ref), ErrorCodes.CREDENTIAL_MISSING, 'secret_not_for_tenant');
    assert.equal(secrets.mayUse(tenantScope(SHOP), ref), false, ref);
  }
  // Whether there is one is not asked and not said.
  for (const [ref, may] of [[`vault:kv/tenants/${SHOP}/crm#key`, true], [`vault:kv/tenants/${SHOP}/no-such#key`, true], ['no reference', false], ['other:kv/x', false]] as const) assert.equal(secrets.mayUse(tenantScope(SHOP), ref), may, ref);
  assert.equal(seen.length, 2);
  for (const prefix of ['kv/tenants/{tenant}', 'kv/{tenant}-x/', 'kv/']) assert.throws(() => createSecrets({ adapters: [adapter], tenantPrefixes: { vault: prefix } }), prefix);
});

test('a store that fails gives a refusal without its words, and a failure is not kept', async () => {
  const answers = [json({ errors: [KEY] }, 500), json({ data: { data: { key: 'v' } } })];
  const s = store((o) => vaultSecrets({ ...o, url: 'https://vault.example', signIn: { kind: 'token', tokenRef: 'env:APP_TOKEN' } }), (_sent, index) => answers[index] as Response);
  const error = await refuses(s.get('vault:kv/a#key'), ErrorCodes.CREDENTIAL_MISSING, 'secret_store_failed');
  assert.doesNotMatch(inspect(error), /local-token/);
  assert.equal(await s.get('vault:kv/a#key'), 'v');
});

test("a provider's key is in the credential header and nowhere else, whatever happens", async () => {
  const headers = ['authorization'];
  const outcomes: Answer[] = [
    () => json({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }] }),
    () => json({ error: KEY }, 401), () => json({ error: KEY }, 400), () => json({ error: KEY }, 500), () => new Response(KEY), () => { throw new Error(KEY); },
  ];
  for (const answer of outcomes) {
    const w = world({ answer });
    const outcome = await w.ask().catch((error: unknown) => error);
    await w.read().catch(() => undefined);
    assert.ok(w.net.sent.every(({ init }) => init.headers['authorization'] === `Bearer ${KEY}`));
    assert.doesNotMatch(w.net.wire(...headers) + w.storage.dump() + JSON.stringify(w.ledger.entries) + inspect(outcome, { depth: 10 }), new RegExp(KEY));
  }
  const refused = world({ answer: (_sent, index) => json({}, index < 2 ? 401 : 500) });
  await refused.ask().catch(() => undefined);
  assert.deepEqual(refused.forgotten, ['env:NEAR_KEY', 'env:NEAR_KEY'], 'the value may have been rotated');
});

test('a sign-in secret that travels in a request body goes to that sign-in and nowhere else, whatever comes back', async () => {
  type Make = (options: RemoteOptions) => SecretAdapter;
  const vault: Make = (o) => vaultSecrets({ ...o, url: 'https://vault.example', signIn: { kind: 'approle', roleId: 'r', secretIdRef: 'env:APP_TOKEN' } });
  const azure: Make = (o) => azureKeyVaultSecrets({ ...o, vaults: ['demo-vault'], signIn: { kind: 'workload-identity', clientId: 'c', directoryId: 'd', tokenRef: 'env:APP_TOKEN' } });
  const google: Make = (o) => googleSecretManagerSecrets({ ...o, projects: ['demo-project'], signIn: { kind: 'workload-identity-federation', audience: 'a', tokenRef: 'env:APP_TOKEN' } });
  const signIns: [Make, ref: string, login: string][] = [
    [vault, 'vault:kv/a#key', 'https://vault.example/v1/auth/approle/login'],
    [azure, 'azure-kv:demo-vault/a', 'https://login.microsoftonline.com/d/oauth2/v2.0/token'],
    [google, 'gcp-sm:demo-project/a', 'https://sts.googleapis.com/v1/token'],
  ];
  for (const [make, ref, login] of signIns) {
    // Each answer repeats the whole request, as a proxy in the way might.
    const echoes: Answer[] = [({ init }) => json(init, 500), ({ init }) => json({ error: init.body }, 400), ({ init }) => new Response(init.body ?? ''), ({ init }) => { throw new Error(init.body); }];
    for (const echo of echoes) {
      const s = store(make, echo);
      const w = world({ secrets: { resolve: async () => s.secrets.resolve(platformScope(), ref as SecretRef), forget: () => undefined } });
      const direct = await s.get(ref).catch((error: unknown) => error);
      const outcome = await w.ask().catch((error: unknown) => error);
      assert.ok(s.net.sent.length > 0 && s.net.sent.every(({ url, init }) => url === login && init.body?.includes(ENV.APP_TOKEN) === true && !JSON.stringify([url, init.headers]).includes(ENV.APP_TOKEN)), ref);
      const written = [w.net.wire(), w.storage.dump(), JSON.stringify(w.ledger.entries), JSON.stringify(w.usage()), inspect(direct, { depth: 10 }), inspect(outcome, { depth: 10 })].join('\n');
      assert.match(written, /credential/);
      assert.doesNotMatch(written, new RegExp(ENV.APP_TOKEN), ref);
    }
  }
});
