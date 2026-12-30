/**
 * The scan for secrets after its second review: a value of hexadecimal digits alone is found as surely as any other,
 * the names that keys and passwords of a deployment have are known, and so are the forms a value is handed to a
 * command in. What is still not found is stated here, each with its line.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretsIn } from '../lib/secret-rules.mjs';

/** The same values at every run. */
function seeded(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const next = seeded(20261231);
const from = (letters: string, size: number): string => Array.from({ length: size }, () => letters[next(letters.length)]).join('');
const hex = (size: number): string => from('0123456789abcdef', size);
const RANDOM = 'q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5aEu0oKiMxSzQwHyVbCnAr'.slice(0, 40);
const found = (line: string): string[] => secretsIn(line).map(({ secret }) => secret);

test('a value of hexadecimal digits alone, as most generators of keys give it, is found: 32, 40 and 64 digits, small and capital, with and without quotes', () => {
  let [tried, missed] = [0, 0];
  for (let run = 0; run < 3000; run += 1) {
    const value = [hex(32), hex(40), hex(64), hex(32).toUpperCase()][run % 4] as string;
    for (const line of [`API_${'KEY'}=${value}`, `  client_${'secret'}: ${value}`, `const api${'Key'} = '${value}';`, `"${'token'}": "${value}"`]) {
      tried += 1;
      if (!found(line).includes(value)) missed += 1;
    }
  }
  // One in thousands has so few different digits that it reads as a placeholder; before, more than four in ten of 32 digits were passed over.
  assert.ok(missed * 2000 < tried, `${missed} of ${tried} were not found`);
});

test('commit ids and digests in honest files are not taken for secrets, and neither is a value of digits that somebody made up', () => {
  const [id, digest] = [hex(40), hex(64)];
  for (const line of [
    `      - uses: actions/checkout@${id} # v4`, `commit ${id}`, `Merge ${id.slice(0, 12)} into ${hex(40)}`, `image: registry.example/app@sha256:${digest}`, `"integrity": "sha256-${digest}"`,
    `digest: ${digest}`, `checksum = ${digest}`, `sha256sum: ${digest}  release.tar`, `"hash": { "alg": "sha-256", "value": "${digest}" }`, `revision=${id}`, `"kid": "${hex(32)}"`, `etag: "${hex(32)}"`, `trace_id=${hex(32)}`,
    `${'token'}: 00000000000000000000000000000000`, `${'secret'}=deadbeefdeadbeefdeadbeefdeadbeef`, `api_${'key'}: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'`, `${'password'}=1111111111111111111111111111111a`,
  ]) assert.deepEqual(found(line), [], line);
});

test('the names that keys and passwords of a deployment have are known, in a file of settings, in code and in JSON', () => {
  const names = ['DB_PASS', 'DB_PASSWD', 'PGPASSWORD', 'REDIS_PASS', 'SIGNING_KEY', 'ENCRYPTION_KEY', 'WRAPPING_KEY', 'MASTER_KEY', 'PRIVATE_KEY', 'HMAC_KEY', 'SESSION_KEY', 'AUTH_KEY', 'DATA_KEY', 'SEALING_KEY', 'JWT_SECRET', 'SECRET_KEY', 'APP_SECRET', 'PEPPER', 'LEDGER_SIGNING_KEY_V2', 'AMEEN_WRAPPING_KEY'];
  for (const name of names) {
    const camel = name.toLowerCase().replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
    for (const value of [RANDOM, hex(32), hex(64)]) {
      for (const line of [`${name}=${value}`, `export ${name}=${value}`, `${name.toLowerCase()}: ${value}`, `  ${name.toLowerCase().replace(/_/g, '-')}: ${value}  # rotate`, `const ${camel} = '${value}';`, `"${camel}": "${value}",`, `${name} = "${value}"`]) {
        assert.deepEqual(found(line), [value], line);
      }
    }
  }
});

test('a value is found in the forms it is handed to a command in: before the command, after -e, in a file for an image, in a list, and with a comma behind it', () => {
  for (const value of [RANDOM, hex(40)]) {
    for (const line of [
      `docker run -e API_${'KEY'}=${value} registry.example/app:1`, `podman run --env DB_${'PASS'}=${value} -p 8080:8080 app`, `API_${'KEY'}=${value} node server.js`, `SIGNING_${'KEY'}=${value} WRAPPING_${'KEY'}=x npm start`,
      `ENV API_${'KEY'} ${value}`, `ENV SIGNING_${'KEY'}=${value} NODE_ENV=production`, `ARG DB_${'PASSWORD'}=${value}`, `      - API_${'KEY'}=${value}`, `  "api${'Key'}": ${value},`, `  ${'secret'}: ${value},`, `client_${'secret'} = ${value}, # old`,
      `--${'password'}=${value} --host db`, `mysql --${'password'}=${value}`,
    ]) assert.deepEqual(found(line), [value], line);
  }
});

test('what the names and forms do not make a secret of: code that names a key, a reference, a path, a variable, a word', () => {
  for (const line of [
    'const signingKey = await signer.currentSigningKeyOfTheTenant(scope, 2);', 'signingKey: createLocalSigningService(heldKeysOfTheNode1),', 'wrappingKeyRef: env:AMEEN_WRAPPING_KEY_OF_THE_DEPLOYMENT_1', 'SIGNING_KEY=${SIGNING_KEY}', 'ENCRYPTION_KEY=$(cat /run/secrets/encryption-key-of-node-1)',
    'ENV SIGNING_KEY_FILE /run/secrets/signing-key-of-the-node-1', 'SIGNING_KEY_FILE=/run/secrets/signing-key-of-the-node-1 node server.js', 'wrapping_key_path: /var/run/keys/wrapping-key-of-node-12', 'encryption_key: <the key of 32 bytes, base64>', 'DB_PASS=changeme', 'master_key: {{ .Values.masterKeyOfTheDeployment1 }}', 'docker run -e API_KEY=$API_KEY_OF_THE_DEPLOYMENT_1 app',
    'export function passesCardCheck(digits: string): boolean {', 'the compass: north-north-west-by-north-12345678', 'bypass: theGuardOfTheActionGateway12345', 'ENV NODE_OPTIONS --max-old-space-size=4096-and-more-123', 'pepper: packages/identity/tests/vectors/pepper-1.json',
    'publicKey: "MCowBQYDK2VwAyEAq7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5aEu0oKiMxSzQ"', 'keyboard: q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5a', 'monkey=q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5a', 'primary_key: q7Rk2ZtX9mB4vN8sLp3WfY6hJc1TdG5a',
  ]) assert.deepEqual(found(line), [], line);
});

test('stated limits: a value on the line after its name, a password without quotes that has signs, and a name that says nothing are not found', () => {
  // As a recipe for a cluster writes it: the name on one line and the value on the next. The scan reads a line at a time.
  assert.deepEqual([`        - name: API_${'KEY'}`, `          value: ${RANDOM}`].flatMap(found), []);
  // A password somebody thought of is told from other text by its quotes.
  assert.deepEqual(found(`${'password'}: Tr0ub4dor&3-horse!`), []);
  // A value in quotes together with its name, as a header is handed to a command.
  assert.deepEqual(found(`curl -H "X-Api-${'Key'}: ${RANDOM}" https://api.example/v1`), []);
  // The command of Windows that sets a variable, a name with a full stop in it, and a name and a value as two attributes.
  assert.deepEqual([`setx API_${'KEY'} ${RANDOM}`, `api.${'key'}=${RANDOM}`, `<add key="Api${'Key'}" value="${RANDOM}" />`].flatMap(found), []);
  // A random value under a name that does not say what it is.
  assert.deepEqual(found(`SETTING_7=${RANDOM}`), []);
});

test('a long line of the words the rules look for is read in a time that grows with its length and not with the square of it', () => {
  for (const word of ['token', 'secret', 'password_', 'API_KEY', 'pass-', 'signing_key', 'A', 'api_key=', 'ENV A ', '--a-']) {
    const line = word.repeat(Math.ceil(200_000 / word.length));
    const began = performance.now();
    secretsIn(line);
    const took = performance.now() - began;
    // Before the bound: 100,000 characters of the first word took seconds, and twice as many four times that.
    assert.ok(took < 2000, `${word}: ${Math.round(took)} ms for ${line.length} characters`);
  }
});
