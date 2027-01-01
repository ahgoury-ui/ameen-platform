/** The pages of a trial: to sign up, what the letter opens, and the one page of the trial itself. All but the last have no script. */
import type { ServerResponse } from 'node:http';
import type { Offer } from '@ameen/control-plane';
import { cryptoRegistry, type LocalizedText } from '@ameen/kernel';
import { SAFE_HEADERS } from './reply.js';
import { wordsIn, type Language } from './trial-texts.js';

const STYLE = 'body{font:1.1rem/1.6 system-ui,sans-serif;margin:2rem auto;max-width:36rem;padding:0 1rem;color:#1b1b1b;background:#fff}button,.go{display:inline-block;font:inherit;padding:.7rem 1.2rem;border:0;border-radius:.4rem;background:#1b4d8f;color:#fff;text-decoration:none;cursor:pointer}button:focus-visible,.go:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #c25700;outline-offset:2px}input[type=email]{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #595959;border-radius:.4rem}input[type=radio],input[type=checkbox]{width:1.5rem;height:1.5rem;vertical-align:middle}fieldset{border:1px solid #949494;border-radius:.4rem;margin:1rem 0}label{display:block;margin:.4rem 0}.wrong{color:#a11212;font-weight:600}.ask{font-weight:600;font-size:1.2rem}nav{text-align:end}@media(min-width:56rem){.beside{margin-inline:2rem 27rem}}section{border-block-start:1px solid #949494;margin-block-start:2rem}';
const STYLE_HASH = Buffer.from(cryptoRegistry.hash('sha-256', STYLE).value, 'base64url').toString('base64');
const escaped = (text: string): string => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);
export const inLanguage = (text: LocalizedText | undefined, language: Language): string => text?.[language] ?? text?.['en'] ?? '';

interface More {
  readonly status?: number;
  readonly cookies?: readonly string[];
  /** Where a form may lead besides its own host. */
  readonly forms?: string;
  readonly head?: string;
  /** The page of the trial has the chat in it. */
  readonly chat?: boolean;
  /** The address of this page in the other language, where it has one. */
  readonly other?: string;
}
function send(response: ServerResponse, language: Language, title: string, body: string, { status = 200, cookies, forms, head = '', chat = false, other }: More = {}): void {
  const words = wordsIn(language);
  const change = other === undefined ? '' : `<nav><a href="${escaped(other)}" lang="${words.otherCode}" hreflang="${words.otherCode}">${words.other}</a></nav>`;
  const html = `<!DOCTYPE html>\n<html ${language === 'ar' ? 'lang="ar" dir="rtl"' : 'lang="en"'}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(title)}</title><style>${STYLE}</style>${head}</head><body${chat ? ' class="beside"' : ''}>${change}<main><h1>${escaped(title)}</h1>${body}</main></body></html>\n`;
  response.writeHead(status, {
    ...SAFE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': String(Buffer.byteLength(html)),
    'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${forms === undefined ? '' : ` ${forms}`}${chat ? "; script-src 'self'; connect-src 'self'; frame-src 'self'" : ''}`,
    ...(cookies ? { 'set-cookie': [...cookies] } : {}),
  });
  response.end(html);
}
const linkTo = (href: string, text: string): string => `<p><a class="go" href="${escaped(href)}">${escaped(text)}</a></p>`;

export function signUpPage(response: ServerResponse, language: Language, offer: Offer, tried: { readonly address: string; readonly pack: string; readonly wrong?: 'address' | 'choice' } = { address: '', pack: '' }): void {
  const words = wordsIn(language);
  const other = `/sign-up?lang=${words.otherCode}`;
  if (!offer.open) return send(response, language, words.closed, `<p>${escaped(words.closedHow)}</p>`, { other });
  const choices = offer.packs.map(({ id, title }, index) => `<label><input type="radio" name="pack" value="${escaped(id)}" required${id === tried.pack || (tried.pack === '' && index === 0) ? ' checked' : ''}> ${escaped(inLanguage(title, language))}</label>`).join('');
  const wrong = tried.wrong === undefined ? '' : `<p class="wrong" id="wrong" role="alert">${escaped(tried.wrong === 'address' ? words.wrong : words.wrongChoice)}</p>`;
  send(response, language, words.signUp, `<p>${escaped(words.intro(offer.days))}</p>${wrong}<form method="post" action="/sign-up"><input type="hidden" name="lang" value="${language}"><p><label for="address">${escaped(words.address)}</label><input id="address" name="address" type="email" dir="ltr" autocomplete="email" maxlength="254" required value="${escaped(tried.address)}" aria-describedby="why${tried.wrong === 'address' ? ' wrong" aria-invalid="true' : ''}"></p><p id="why">${escaped(words.addressWhy)}</p><fieldset><legend>${escaped(words.pack)}</legend>${choices}</fieldset><p><button>${escaped(words.send)}</button></p></form>`, { other, ...(tried.wrong === undefined ? {} : { status: 400 }) });
}

/** What somebody hears who asked for a link, or whose link did not lead anywhere. */
export function saidPage(response: ServerResponse, language: Language, what: 'sent' | 'full' | 'closed' | 'network' | 'day' | 'over' | 'trouble' | 'out' | 'ended', more: More & { readonly anew?: string } = {}): void {
  const words = wordsIn(language);
  const { anew, ...rest } = more;
  send(response, language, words[what], `<p>${escaped(words[`${what}How`])}</p>${anew === undefined ? '' : linkTo(anew, words.anew)}`, rest);
}

/** Opening it does nothing: programs that look into mails open links too. */
export function openPage(response: ServerResponse, language: Language, { code, address, asked, forms, cookies }: { readonly code: string; readonly address: string; readonly asked: boolean; readonly forms: string; readonly cookies: readonly string[] }): void {
  const words = wordsIn(language);
  const body = `<p>${escaped(words.makeFor)} <strong><bdi>${escaped(address)}</bdi></strong>.</p><p>${asked ? escaped(words.makeOwn) : `<strong>${escaped(words.makeOther)}</strong>`}</p><form method="post" action="/sign-up/open"><input type="hidden" name="lang" value="${language}"><input type="hidden" name="code" value="${escaped(code)}"><p><button>${escaped(words.go)}</button></p></form>`;
  send(response, language, words.make, body, { forms, cookies, other: `/sign-up/open?code=${encodeURIComponent(code)}&lang=${words.otherCode}` });
}

/** The cookie that is set here is for this host alone, so the browser has to come from here to bring it. */
export function enteredPage(response: ServerResponse, language: Language, cookies: readonly string[]): void {
  const words = wordsIn(language);
  send(response, language, words.inside, linkTo('/trial', words.enter), { cookies, head: '<meta http-equiv="refresh" content="0;url=/trial">' });
}

export function trialPage(response: ServerResponse, language: Language, { endsAt, question, notSure = false }: { readonly endsAt: string; readonly question: string; readonly notSure?: boolean }): void {
  const words = wordsIn(language);
  const day = endsAt.slice(0, 10);
  const body = [
    `<p>${escaped(words.about)}</p><p>${escaped(words.ask)}</p><p class="ask">${escaped(question)}</p><p>${escaped(words.chat)}</p><noscript><p class="wrong">${escaped(words.noScript)}</p></noscript>`,
    linkTo(`/admin?lang=${language}`, words.console), `<p>${escaped(words.consoleHow)}</p>`,
    `<p>${escaped(words.until)} <time datetime="${day}" dir="ltr">${day}</time>. ${escaped(words.untilHow)}</p>`,
    `<section><h2>${escaped(words.end)}</h2>${notSure ? `<p class="wrong" role="alert">${escaped(words.notSure)}</p>` : ''}<form method="post" action="/trial/end"><input type="hidden" name="lang" value="${language}"><p>${escaped(words.endHow)}</p><label><input type="checkbox" name="sure" value="yes" required> ${escaped(words.sure)}</label><p><button>${escaped(words.endButton)}</button></p></form></section>`,
  ].join('');
  const head = `<script src="/widget.js" data-locale="${language}" data-question="${escaped(question)}" defer></script><script src="/trial/page.js" defer></script>`;
  send(response, language, words.trial, body, { head, chat: true, other: `/trial?lang=${words.otherCode}`, ...(notSure ? { status: 400 } : {}) });
}

/** Signs the chat in as the made-up customer, and opens it. */
export const TRIAL_SCRIPT = `{
  const chat = window.ameenChat;
  chat?.signIn(async () => {
    const answer = await fetch('/trial/token', { method: 'POST' });
    if (!answer.ok) throw new Error('nobody is signed in');
    return (await answer.json()).token;
  });
  chat?.open();
}
`;
