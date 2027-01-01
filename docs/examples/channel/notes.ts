/** The channel at work: a signed request comes in, one note becomes one turn, and the answer goes back in the reply. Nothing here reads what somebody means. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { consentIn } from '@ameen/channels';
import { ErrorCodes, PlatformError, SecretValue, cryptoRegistry, isPlatformError, platformScope, tenantIdOf, tenantScope, withTenant, type JsonObject, type Principal, type SecretRef, type Tenant, type TenantScope, type TurnInput } from '@ameen/kernel';
import type { Modules } from '@ameen/server';
import { NOTES, notesChannel, paragraphs, type NoteOut } from './channel.ts';
import { createLines, type Line } from './lines.ts';

const MOST_BYTES = 16 * 1024;
const MOST_TEXT = 4000;
const MINUTE = 60_000;
const NOTES_A_MINUTE = 20;
const TRIES_ON_A_LINE = 5;
const TRIES_IN_ALL = 300;
const HOW_TO_SIGN_IN = 'To sign in, open our site, sign in there and choose "Notes". It shows 8 digits. Send them to me here. Never pass them on.';

export interface NotesOptions {
  readonly modules: Modules;
  /** Where the secret lies that the provider signs with, by tenant. A tenant that is not here has no such channel. */
  readonly secrets: Readonly<Record<string, SecretRef>>;
}
interface Note {
  readonly id: string;
  readonly from: string;
  readonly text: string;
  readonly at: number;
}
/** What is said, and what becomes of the line. */
interface Outcome {
  readonly out: NoteOut;
  readonly line: Line;
}

const say = (...parts: readonly string[]): NoteOut => ({ text: paragraphs(...parts), choices: [] });

function readNote(bytes: Uint8Array): Note {
  let found: Partial<Record<keyof Note, unknown>>;
  try {
    found = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as typeof found;
  } catch {
    throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'notes: this is no note');
  }
  const { id, from, text, at } = found ?? {};
  const isText = (value: unknown, most: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= most;
  if (!isText(id, 200) || !isText(from, 200) || !isText(text, MOST_TEXT) || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'notes: this is no note');
  return { id, from, text: text.trim(), at };
}

async function readBytes(request: IncomingMessage): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'notes: too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Whoever signed in on the line, or the line itself: known again, and not known by name. */
function callerOf(scope: TenantScope, id: string, { signedIn }: Line, now: number): Principal {
  const base = { kind: 'customer' as const, tenantId: tenantIdOf(scope), roles: [], scopes: [] };
  if (!signedIn) return { ...base, id, authLevel: 'identified', authenticatedAt: new Date(now).toISOString() };
  return { ...base, id: signedIn.customerId, authLevel: signedIn.level, ...(signedIn.labels ? { accessLabels: signedIn.labels } : {}), authenticatedAt: signedIn.since, expiresAt: new Date(signedIn.until).toISOString() };
}

export function createNotes({ modules, secrets }: NotesOptions) {
  const { clock, identity, store, trust, registry, runtime, settings, refusals } = modules;
  const lines = createLines(modules);
  trust.register({ sources: [lines.source] });

  async function noticeOf(scope: TenantScope, locale: string): Promise<string> {
    const notices = ((await registry.section(scope, 'disclosures'))?.content ?? []) as unknown as readonly { readonly locale: string; readonly text: string }[];
    const text = (notices.find((one) => one.locale === locale) ?? notices[0])?.text;
    if (text === undefined) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'notes: there is no notice to begin with');
    return text;
  }

  /** The signature is over the very bytes that came. It is looked at before anything in them is. */
  async function checkSignature(scope: TenantScope, ref: SecretRef, bytes: Uint8Array, value: unknown): Promise<void> {
    const secret = await modules.secrets.resolve(scope, ref);
    const key = cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: NOTES, bytes: new TextEncoder().encode(secret.reveal()) });
    try {
      cryptoRegistry.verifyMac(key, { alg: 'hmac-sha-256', kid: NOTES, value: String(value) }, bytes);
    } catch {
      throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'notes: the signature is not that of the provider');
    }
  }

  /** While a consent is missing it is asked for, and nothing else is done with what somebody writes. */
  async function consent(scope: TenantScope, line: Line, caller: Principal, { text }: Note, locale: string): Promise<Outcome | undefined> {
    const { asked, ...rest } = line;
    const answer = asked ? consentIn(text) : undefined;
    if (asked && answer === 'agree' && (await trust.consent.activeVersion(scope, asked.purpose))?.version === asked.version) await trust.consent.grant(scope, { subjectId: caller.id, ...asked, channel: NOTES });
    for (const purpose of settings.requiredConsent) {
      if ((await trust.consent.check(scope, { subjectId: caller.id, purpose })).granted) continue;
      const active = await trust.consent.activeVersion(scope, purpose);
      if (!active) throw new PlatformError(ErrorCodes.CONSENT_MISSING, 'notes: a consent is needed, and there is no text for it');
      if (answer === 'decline') return { out: say('You did not agree, so I cannot help you here.'), line: rest };
      const [inWords, words] = Object.entries(active.texts).find(([name]) => name === locale) ?? Object.entries(active.texts)[0] ?? ['', ''];
      return { out: say(asked ? '' : await noticeOf(scope, locale), words, 'To go on, write: I agree'), line: { ...rest, asked: { purpose, version: active.version, locale: inWords } } };
    }
    return answer === 'agree' ? { out: say('Thank you. Please write again what you need.'), line: rest } : undefined;
  }

  /** The digits of the site. Another person, so another conversation. */
  async function signIn(scope: TenantScope, id: string, line: Line, note: Note): Promise<Outcome> {
    // Every try counts, before anything is looked up: for the line, and for all lines together.
    const tries = [await lines.count(scope, `tries\n${id}`, 60 * MINUTE) > TRIES_ON_A_LINE, await lines.count(scope, 'tries', 60 * MINUTE) > TRIES_IN_ALL];
    if (tries.includes(true)) return { out: say('That was too often. Please try again in an hour.'), line };
    const who = await lines.redeem(scope, note.text, note.id);
    if (!who) return { out: say('Those are not the digits that the site shows. Please look again.'), line };
    await trust.ledger.append(scope, { type: 'notes.signed_in', actor: { kind: 'customer', id: who.customerId }, subject: id, data: { level: who.level }, occurredAt: new Date(clock.now()).toISOString() });
    return { out: say('You are signed in here for one hour at most. Please write again what you need. To end it sooner, write: sign out'), line: { ...lines.newLine(), signedIn: who } };
  }

  async function turn(scope: TenantScope, id: string, line: Line, caller: Principal, note: Note, locale: string): Promise<Outcome> {
    const { choices, ...rest } = line;
    // A number means the last answer, and only when it was written after that.
    const chosen = choices && note.at >= choices.at && /^\d{1,2}$/.test(note.text) ? choices.list[Number(note.text) - 1]?.input : undefined;
    const input: TurnInput = chosen ?? { kind: 'text', text: note.text };
    const request = await notesChannel.toTurn(scope, { id: note.id, sessionId: line.sessionId, line: id, input, locale, receivedAt: new Date(Math.min(note.at, clock.now())).toISOString() }, caller);
    const response = await runtime.run(scope, request);
    const { status, error, handoff } = response;
    // Nothing was done yet, for instance because the turn before still runs: the provider sends it again.
    if (status === 'failed' && error?.retryable === true && error.code === ErrorCodes.UNAVAILABLE) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'notes: not now');
    const out = notesChannel.fromResponse(scope, response) as NoteOut;
    const unknown = !line.signedIn && (status === 'needs_step_up' || error?.code === ErrorCodes.UNAUTHENTICATED || handoff?.signIn !== undefined);
    return { out: unknown ? { ...out, text: paragraphs(out.text, HOW_TO_SIGN_IN) } : out, line: { ...rest, ...(unknown ? { signing: true } : {}), ...(out.choices.length > 0 ? { choices: { at: clock.now(), list: out.choices } } : {}) } };
  }

  async function answer(scope: TenantScope, { defaultLocale: locale }: Tenant, id: string, line: Line, note: Note): Promise<Outcome> {
    const caller = callerOf(scope, id, line, clock.now());
    if (line.signing && /^\d{8}$/.test(note.text)) return signIn(scope, id, line, note);
    if (line.signedIn && /^sign out$/i.test(note.text)) return { out: say('You are signed out here.'), line: lines.newLine() };
    return (await consent(scope, line, caller, note, locale)) ?? turn(scope, id, line, caller, note, locale);
  }

  /** One note, and what is said to it. */
  async function take(scope: TenantScope, tenant: Tenant, bytes: Uint8Array): Promise<string> {
    const note = readNote(bytes);
    const id = await lines.idOf(scope, note.from);
    const { line, version } = await lines.open(scope, id);
    if (line.last?.id === note.id) return line.last.text;
    if ((await lines.count(scope, `notes\n${id}`, MINUTE)) > NOTES_A_MINUTE) throw new PlatformError(ErrorCodes.RATE_LIMITED, 'notes: too many on this line');
    const { out, line: next } = await answer(scope, tenant, id, line, note);
    await lines.save(scope, id, { ...next, last: { id: note.id, text: out.text } }, version);
    return out.text;
  }

  async function serve(request: IncomingMessage): Promise<JsonObject> {
    const at = `${request.method ?? ''} ${request.url ?? ''}`;
    if (at !== 'POST /notes' && at !== 'POST /notes/digits') throw new PlatformError(ErrorCodes.NOT_FOUND, 'notes: there is nothing here');
    // The tenant is the one the host belongs to, and never one that the request names.
    const scope = tenantScope(await identity.resolveTenant({ credential: { kind: 'none' }, host: request.headers.host ?? '' }));
    const tenant = (await store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant;
    const ref = Object.hasOwn(secrets, scope.tenantId) ? secrets[scope.tenantId] : undefined;
    if (!tenant || ref === undefined) throw new PlatformError(ErrorCodes.NOT_FOUND, 'notes: this tenant has no such channel');
    return withTenant(tenant, async () => {
      if (at === 'POST /notes/digits') {
        const who = await identity.authenticate(scope, { kind: 'bearer', token: new SecretValue(/^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1] ?? '') });
        if (who.kind !== 'customer' || who.authLevel === 'anonymous') throw new PlatformError(ErrorCodes.UNAUTHENTICATED, 'notes: only for somebody who is signed in');
        return { digits: await lines.offer(scope, who) };
      }
      const bytes = await readBytes(request);
      await checkSignature(scope, ref, bytes, request.headers['x-notes-signature']).catch((error: unknown) => {
        refusals.later(scope, 'notes.request.refused', 'web-request', { reason: isPlatformError(error) ? error.code : 'internal' });
        throw error;
      });
      return { text: await take(scope, tenant, bytes) };
    });
  }

  const STATUS: Readonly<Record<string, number>> = { tenant_missing: 404, not_found: 404, unauthenticated: 401, validation_failed: 400, rate_limited: 429, unavailable: 503, conflict: 503 };
  return {
    /** For `http.createServer`. An error says its code and nothing else. */
    async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
      const { status, body } = await serve(request).then((answered) => ({ status: 200, body: answered }), (error: unknown) => {
        const code = isPlatformError(error) ? error.code : ErrorCodes.INTERNAL;
        return { status: STATUS[code] ?? 500, body: { error: code } as JsonObject };
      });
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(status === 503 || status === 429 ? { 'retry-after': '5' } : {}) }).end(JSON.stringify(body));
    },
  };
}
