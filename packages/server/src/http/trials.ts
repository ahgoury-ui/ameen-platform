/**
 * The way from a public page into a trial, over HTTP. Two pages at a host of their own, where
 * nobody is signed in and every limit is asked before anything is done; and at the host of a trial
 * the one page of it, for the browser that came through the link. Decision 0128.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Trials } from '@ameen/control-plane';
import { ErrorCodes, isPlatformError, isoTimestamp, tenantScope, type AuditLedgerPort, type Clock, type CryptoRegistry, type Tenant } from '@ameen/kernel';
import type { LoadedPack } from '@ameen/packs';
import { errorFields, type Log } from '../log.js';
import type { Refusals } from '../refusals.js';
import { trialCookie, trialWordOf } from '../trials/door.js';
import { SIGN_UP, SIGN_UP_OPEN, hostOfTrial, placeOf } from '../trials/index.js';
import type { TrialsSetting } from '../trials/settings.js';
import { TRIAL_OWNER, type TrialSignIn } from '../trials/sign-in.js';
import type { Addresses } from './address.js';
import { readBytes } from './body.js';
import type { Entrance, HostArrival } from './enter.js';
import { AddressGate } from './limits.js';
import { HttpError, SAFE_HEADERS, isFault, sendJson } from './reply.js';
import { cookiesOf, isSecureHost, originOf } from './sign-in.js';
import { TRIAL_SCRIPT, enteredPage, inLanguage, openPage, saidPage, signUpPage, trialPage } from './trial-pages.js';
import { languageOf, type Language } from './trial-texts.js';

/** `openapi.json` describes exactly these beside the others. */
export const TRIAL_ENDPOINTS = Object.freeze([`GET ${SIGN_UP}`, `POST ${SIGN_UP}`, `GET ${SIGN_UP_OPEN}`, `POST ${SIGN_UP_OPEN}`, 'GET /trial', 'GET /trial/page.js', 'GET /trial/enter', 'POST /trial/token', 'POST /trial/end'] as const);
const FORM_BYTES = 4096;
/** Of one process, before the store is asked anything: pages and presses of one network in a minute. */
const PER_MINUTE = 60;
const BROWSER_SECONDS = 24 * 60 * 60;

export interface TrialsHttpOptions {
  readonly settings: TrialsSetting | undefined;
  readonly trials: Pick<Trials, 'offer' | 'ask' | 'look' | 'open' | 'end'>;
  readonly signIn: TrialSignIn;
  readonly packs: readonly LoadedPack[];
  readonly addresses: Addresses;
  readonly entrance: Pick<Entrance, 'arriveAtHost'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly refusals: Refusals;
  readonly crypto: Pick<CryptoRegistry, 'randomToken'>;
  readonly clock: Clock;
  readonly log: Log;
  readonly bodyMs: number;
  readonly production: boolean;
}
export interface TrialsHttp {
  owns(path: string): boolean;
  serve(request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: HostArrival) => void): Promise<void>;
}

const redirect = (response: ServerResponse, location: string, cookies: readonly string[] = []): void => {
  response.writeHead(303, { ...SAFE_HEADERS, location, 'content-length': '0', ...(cookies.length > 0 ? { 'set-cookie': [...cookies] } : {}) });
  response.end();
};

/** A form of our own page and of no other. Our pages name no referrer, and some browsers then call the origin of a form `null`: what counts there is the site. */
function mustBeOwn(request: IncomingMessage, host: string, production: boolean): void {
  const { origin } = request.headers;
  const site = request.headers['sec-fetch-site'];
  const isOwn = origin === originOf(host, production) ? site === undefined || site === 'same-origin' : (origin === undefined || origin === 'null') && site === 'same-origin';
  if (!isOwn) throw new HttpError(ErrorCodes.FORBIDDEN, 403, 'not_from_the_page');
}
const formOf = async (request: IncomingMessage, bodyMs: number): Promise<URLSearchParams> => new URLSearchParams(new TextDecoder().decode(await readBytes(request, FORM_BYTES, bodyMs)));

/** The two pages before there is a trial. */
function signUpOf(options: TrialsHttpOptions, settings: TrialsSetting) {
  const { trials, signIn, addresses, crypto, production, bodyMs } = options;
  const isSecure = isSecureHost(settings.host, production);
  const name = `${isSecure ? '__Host-' : ''}ameen_sign_up`;
  /** What only this browser holds: whoever opens the link with it is who asked. */
  const browserOf = (request: IncomingMessage): { readonly browser: string; readonly cookies: readonly string[] } => {
    const held = cookiesOf(request).get(name) ?? '';
    const browser = /^[\w-]{43}$/.test(held) ? held : crypto.randomToken(32);
    return { browser, cookies: [`${name}=${browser}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${BROWSER_SECONDS}${isSecure ? '; Secure' : ''}`] };
  };
  const forms = (): string => placeOf(`*.${settings.trials}`, settings, production);

  return {
    page: async (response: ServerResponse, language: Language): Promise<void> => signUpPage(response, language, await trials.offer()),
    async ask(request: IncomingMessage, response: ServerResponse): Promise<void> {
      const form = await formOf(request, bodyMs);
      const language = languageOf(form.get('lang'));
      const [address, pack] = [(form.get('address') ?? '').slice(0, 300), form.get('pack') ?? ''];
      const offer = await trials.offer();
      if (!offer.packs.some(({ id }) => id === pack)) return signUpPage(response, language, offer, { address, pack, wrong: 'choice' });
      const { browser, cookies } = browserOf(request);
      try {
        const said = await trials.ask({ address, pack, locale: language, network: addresses.client(request), browser });
        return saidPage(response, language, said, { cookies, ...(said === 'network' || said === 'day' ? { status: 429 } : {}) });
      } catch (error) {
        if (isPlatformError(error) && error.code === ErrorCodes.VALIDATION_FAILED) return signUpPage(response, language, offer, { address, pack, wrong: 'address' });
        throw error;
      }
    },
    async look(request: IncomingMessage, response: ServerResponse, url: URL, language: Language): Promise<void> {
      const { browser, cookies } = browserOf(request);
      const code = url.searchParams.get('code') ?? '';
      const found = code.length > 100 ? undefined : await trials.look(code, browser);
      if (!found) return saidPage(response, language, 'over', { status: 404, anew: `${SIGN_UP}?lang=${language}` });
      // The page speaks the language of the letter it was opened from, whatever the browser says.
      return openPage(response, languageOf(url.searchParams.get('lang') ?? found.locale), { code, address: found.address, asked: found.asked, forms: forms(), cookies });
    },
    async open(request: IncomingMessage, response: ServerResponse): Promise<void> {
      const form = await formOf(request, bodyMs);
      const language = languageOf(form.get('lang'));
      const { browser, cookies } = browserOf(request);
      const code = form.get('code') ?? '';
      const opened = code.length > 100 ? ({ is: 'gone' } as const) : await trials.open(code, browser);
      if (opened.is === 'gone') return saidPage(response, language, 'over', { status: 404, cookies, anew: `${SIGN_UP}?lang=${language}` });
      if (opened.is !== 'open') return saidPage(response, language, opened.is, { cookies });
      const word = await signIn.hand(tenantScope(opened.id));
      return redirect(response, `${placeOf(hostOfTrial(settings, opened.id), settings, production)}/trial/enter?word=${word}&lang=${language}`, cookies);
    },
  };
}

/** The page of the trial, at its own host, for whoever came in through the link. */
function insideOf(options: TrialsHttpOptions, settings: TrialsSetting) {
  const { trials, signIn, packs, ledger, clock, refusals, log, production, bodyMs } = options;
  const anew = (language: Language): string => `${placeOf(settings.host, settings, production)}${SIGN_UP}?lang=${language}`;
  const isIn = async (request: IncomingMessage, { tenant, scope, host }: HostArrival): Promise<string | undefined> => {
    const word = trialWordOf(request, host, production);
    return (await signIn.isIn(tenant, scope, word)) ? word : undefined;
  };
  const questionOf = ({ packIds }: Tenant, language: Language): string => inLanguage(packs.find(({ id }) => id === packIds[0])?.content.manifest.firstQuestions?.[0], language);
  const page = (response: ServerResponse, language: Language, { tenant }: HostArrival, notSure = false): void => trialPage(response, language, { endsAt: tenant.trial?.endsAt ?? '', question: questionOf(tenant, language), notSure });

  return {
    async enter(response: ServerResponse, url: URL, language: Language, { scope, host, address }: HostArrival): Promise<void> {
      const entered = await signIn.enter(scope, (url.searchParams.get('word') ?? '').slice(0, 100));
      if (!entered) {
        refusals.note(scope, 'server.staff.sign_in_failed', address, { reason: 'trial_word' });
        return saidPage(response, language, 'out', { status: 403, anew: anew(language) });
      }
      await ledger.append(scope, { type: 'server.staff.signed_in', actor: { kind: 'staff', id: TRIAL_OWNER }, subject: 'console', data: {}, occurredAt: isoTimestamp(clock) }).catch((error: unknown) => log('error', 'console.sign_in.unrecorded', { tenant: scope.tenantId, ...errorFields(error) }));
      return enteredPage(response, language, [trialCookie(host, production, entered.word)]);
    },
    async show(request: IncomingMessage, response: ServerResponse, language: Language, arrival: HostArrival): Promise<void> {
      return (await isIn(request, arrival)) === undefined ? saidPage(response, language, 'out', { status: 401, anew: anew(language) }) : page(response, language, arrival);
    },
    async token(request: IncomingMessage, response: ServerResponse, { scope, host }: HostArrival): Promise<void> {
      return sendJson(response, 200, { token: await signIn.chat(scope, trialWordOf(request, host, production)) });
    },
    async end(request: IncomingMessage, response: ServerResponse, arrival: HostArrival): Promise<void> {
      const form = await formOf(request, bodyMs);
      const language = languageOf(form.get('lang'));
      if ((await isIn(request, arrival)) === undefined) return saidPage(response, language, 'out', { status: 401, anew: anew(language) });
      if (form.get('sure') !== 'yes') return page(response, language, arrival, true);
      await trials.end(arrival.tenant.id, { why: 'person', by: { kind: 'staff', id: TRIAL_OWNER } });
      return saidPage(response, language, 'ended', { cookies: [trialCookie(arrival.host, production, '', 0)] });
    },
  };
}

export function createTrialsHttp(options: TrialsHttpOptions): TrialsHttp {
  const { settings, addresses, entrance, clock, production, log } = options;
  const missing = (): HttpError => new HttpError(ErrorCodes.NOT_FOUND, 404, 'no_such_endpoint');
  const gate = new AddressGate({ now: () => clock.now(), perMinute: PER_MINUTE });
  const [before, inside] = settings ? [signUpOf(options, settings), insideOf(options, settings)] : [];

  async function signUp(at: (typeof TRIAL_ENDPOINTS)[number], request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const host = (addresses.host(request) ?? '').slice(0, 262).toLowerCase();
    if (!before || host.replace(/:\d{1,5}$/, '') !== settings?.host) throw missing();
    if (gate.hit(addresses.client(request)).over) throw new HttpError(ErrorCodes.RATE_LIMITED, 429, 'address_over_limit', 60);
    const language = languageOf(url.searchParams.get('lang') ?? request.headers['accept-language']);
    if (at === `GET ${SIGN_UP}`) return before.page(response, language);
    if (at === `GET ${SIGN_UP_OPEN}`) return before.look(request, response, url, language);
    mustBeOwn(request, host, production);
    return at === `POST ${SIGN_UP}` ? before.ask(request, response) : before.open(request, response);
  }
  async function trial(at: (typeof TRIAL_ENDPOINTS)[number], request: IncomingMessage, response: ServerResponse, url: URL, onArrival: (arrival: HostArrival) => void): Promise<void> {
    const arrival = await entrance.arriveAtHost(request, { few: false });
    if (!inside || !arrival.tenant.trial) throw missing();
    onArrival(arrival);
    const language = languageOf(url.searchParams.get('lang') ?? arrival.tenant.defaultLocale);
    if (at === 'GET /trial/enter') return inside.enter(response, url, language, arrival);
    if (at === 'GET /trial') return inside.show(request, response, language, arrival);
    mustBeOwn(request, arrival.host, production);
    return at === 'POST /trial/token' ? inside.token(request, response, arrival) : inside.end(request, response, arrival);
  }

  return {
    owns: (path) => path === SIGN_UP || path.startsWith(`${SIGN_UP}/`) || path === '/trial' || path.startsWith('/trial/'),
    async serve(request, response, url, onArrival) {
      const at = `${request.method ?? ''} ${url.pathname}` as (typeof TRIAL_ENDPOINTS)[number];
      if (!TRIAL_ENDPOINTS.some((one) => one.endsWith(` ${url.pathname}`))) throw missing();
      if (!TRIAL_ENDPOINTS.includes(at)) throw new HttpError(ErrorCodes.VALIDATION_FAILED, 405, 'method_not_allowed');
      if (at === 'GET /trial/page.js') {
        response.writeHead(200, { ...SAFE_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'content-length': String(Buffer.byteLength(TRIAL_SCRIPT)) });
        return void response.end(TRIAL_SCRIPT);
      }
      try {
        return await (url.pathname.startsWith(SIGN_UP) ? signUp(at, request, response, url) : trial(at, request, response, url, onArrival));
      } catch (error) {
        // Somebody at a button hears in words that they can press it again; what it was is for the log.
        const isOurs = isFault(error) || (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE);
        if (!isOurs || at === 'POST /trial/token' || response.headersSent) throw error;
        log('error', 'trials.page.failed', { page: url.pathname, ...errorFields(error) });
        return saidPage(response, languageOf(url.searchParams.get('lang') ?? request.headers['accept-language']), 'trouble', { status: 503 });
      }
    },
  };
}
