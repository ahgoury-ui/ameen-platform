/**
 * The two ways a letter takes. Into a directory, where whoever runs the platform on their own
 * computer reads it: nothing is sent. Or to an address that takes `{ from, to, subject, text }` as
 * JSON with a bearer key, as several mail services do and a few lines in front of any other.
 * It goes through the guard for outgoing requests, as the operator. See decision 0128.
 */
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Outbound } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, type CryptoRegistry, type Mail, type MailPort, type SecretRef, type SecretsPort } from '@ameen/kernel';
import { RESERVED_TENANT } from '../platform-log.js';

/** Somebody's address is in a letter: none stays for longer than its link would hold, and a while to read it. */
const KEPT_MS = 60 * 60_000;
const NAME = /^\d+-[0-9a-f]{12}\.txt$/;
const SEND_MS = 15_000;

export function createMailDirectory(directory: string, crypto: Pick<CryptoRegistry, 'randomBytes'>): MailPort {
  let last = 0;
  async function tidy(): Promise<void> {
    for (const name of (await readdir(directory)).filter((one) => NAME.test(one))) {
      const at = join(directory, name);
      // Another server may have removed it already.
      const age = await stat(at).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
      if (age > KEPT_MS) await rm(at, { force: true });
    }
  }
  return Object.freeze({
    name: 'directory',
    async send(_scope, { to, subject, text }: Mail) {
      await mkdir(directory, { recursive: true });
      await tidy();
      // Two of one moment have an order too.
      last = Math.max(Date.now(), last + 1);
      const name = `${last}-${Buffer.from(crypto.randomBytes(6)).toString('hex')}.txt`;
      // Whoever watches the directory never sees half a letter.
      await writeFile(join(directory, `${name}.part`), `To: ${to}\nSubject: ${subject}\n\n${text}`, { mode: 0o600 });
      await rename(join(directory, `${name}.part`), join(directory, name));
    },
  } satisfies MailPort);
}

export interface PostDeps {
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly secrets: Pick<SecretsPort, 'resolve'>;
}

export function createMailPost({ url, credentialRef, from }: { readonly url: string; readonly credentialRef: SecretRef; readonly from: string }, { outbound, secrets }: PostDeps): MailPort {
  return Object.freeze({
    name: 'https',
    async send(scope, { id, to, subject, text }: Mail) {
      const key = await secrets.resolve(scope, credentialRef);
      const pinned = await outbound.check(RESERVED_TENANT, url);
      const reply = await outbound.send(pinned, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${key.reveal().trim()}`, 'idempotency-key': id },
        body: JSON.stringify({ from, to, subject, text }), maxResponseBytes: 65_536, timeoutMs: SEND_MS,
      });
      // What it answered may hold the address, and is for no log.
      if (reply.status < 200 || reply.status > 299) throw new PlatformError(ErrorCodes.UNAVAILABLE, `the address that sends letters answered ${reply.status}`);
    },
  } satisfies MailPort);
}

