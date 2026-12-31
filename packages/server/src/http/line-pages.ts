/** The two pages of a customer who signs in for a conversation elsewhere. No script, no name, no number but its last two digits; in English and Arabic. */
import type { ServerResponse } from 'node:http';
import { cryptoRegistry } from '@ameen/kernel';
import { SAFE_HEADERS } from './reply.js';

const TEXTS = {
  en: {
    title: 'Sign in for your conversation', forWhich: 'This signs in the WhatsApp conversation of the number that ends in', forWhichUnknown: 'This signs in one WhatsApp conversation.', warn: 'Go on only if you asked for this yourself, in your own conversation, a moment ago. If somebody else sent you this page, close it.',
    go: 'Go on to sign in', digits: 'Type these 8 digits in the conversation:', digitsWarn: 'Type them only in your own conversation. Whoever gets them from you is signed in as you. Nobody from us asks for them.', over: 'This page can no longer be used.', overHow: 'Nobody was signed in. Go back to the conversation and ask again.',
  },
  ar: {
    title: 'تسجيل الدخول لمحادثتك', forWhich: 'يسجّل هذا الدخول لمحادثة واتساب الخاصة بالرقم المنتهي بـ', forWhichUnknown: 'يسجّل هذا الدخول لمحادثة واتساب واحدة.', warn: 'تابع فقط إذا طلبت ذلك بنفسك في محادثتك قبل لحظات. إذا أرسل إليك شخص آخر هذه الصفحة فأغلقها.',
    go: 'المتابعة لتسجيل الدخول', digits: 'اكتب هذه الأرقام الثمانية في المحادثة:', digitsWarn: 'اكتبها في محادثتك أنت فقط. من يحصل عليها منك يُسجَّل دخوله باسمك. لن يطلبها منك أحد من طرفنا.', over: 'لم يعد بالإمكان استخدام هذه الصفحة.', overHow: 'لم يُسجَّل دخول أحد. ارجع إلى المحادثة واطلب من جديد.',
  },
} as const;
const STYLE = 'body{font:1.1rem/1.6 system-ui,sans-serif;margin:2rem auto;max-width:32rem;padding:0 1rem;color:#1b1b1b;background:#fff}button{font:inherit;padding:.7rem 1.2rem;border:0;border-radius:.4rem;background:#1b4d8f;color:#fff}.digits{font-size:2rem;letter-spacing:.3rem;font-weight:600}';
const STYLE_HASH = Buffer.from(cryptoRegistry.hash('sha-256', STYLE).value, 'base64url').toString('base64');
const escaped = (text: string): string => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);

type Words = (typeof TEXTS)['en'] | (typeof TEXTS)['ar'];
const wordsOf = (locale: string): Words => TEXTS[/^ar\b/i.test(locale) ? 'ar' : 'en'];

function send(response: ServerResponse, status: number, locale: string, body: string, more: { readonly forms?: readonly string[]; readonly cookies?: readonly string[] } = {}): void {
  const arabic = /^ar\b/i.test(locale);
  const html = `<!DOCTYPE html>\n<html ${arabic ? 'lang="ar" dir="rtl"' : 'lang="en"'}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${wordsOf(locale).title}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>\n`;
  response.writeHead(status, {
    ...SAFE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-length': String(Buffer.byteLength(html)),
    'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; frame-ancestors 'none'; form-action ${["'self'", ...(more.forms ?? [])].join(' ')}`,
    ...(more.cookies ? { 'set-cookie': [...more.cookies] } : {}),
  });
  response.end(html);
}

export interface Asked {
  readonly locale: string;
  readonly code: string;
  /** The end of the number, where it is known. */
  readonly ending?: string;
  readonly action: string;
  /** Where the browser is sent on to: a browser follows a form only to where the page says it may lead. */
  readonly issuers: readonly { readonly issuer: string; readonly origin: string }[];
}

/** Opening it does nothing: programs that make previews open links too. */
export function askPage(response: ServerResponse, { locale, code, ending, action, issuers }: Asked): void {
  const words = wordsOf(locale);
  const several = issuers.length > 1;
  const forms = issuers.map(({ issuer }) => `<form method="post" action="${escaped(action)}"><input type="hidden" name="code" value="${escaped(code)}"><input type="hidden" name="issuer" value="${escaped(issuer)}"><p><button>${words.go}${several ? ` (<bdi>${escaped(new URL(issuer).host)}</bdi>)` : ''}</button></p></form>`);
  send(response, 200, locale, `<h1>${words.title}</h1><p>${ending === undefined ? words.forWhichUnknown : `${words.forWhich} <bdi>${escaped(ending)}</bdi>.`}</p><p><strong>${words.warn}</strong></p>${forms.join('')}`, { forms: [...new Set(issuers.map(({ origin }) => origin))] });
}

export function digitsPage(response: ServerResponse, locale: string, digits: string, cookies: readonly string[]): void {
  const words = wordsOf(locale);
  send(response, 200, locale, `<h1>${words.title}</h1><p>${words.digits}</p><p class="digits" dir="ltr">${escaped(digits.replace(/(\d{4})(?=\d)/, '$1 '))}</p><p><strong>${words.digitsWarn}</strong></p>`, { cookies });
}

/** The same for a code nobody made, one that was used and one whose time is over. Whose it was is not known, so it is said in both languages. */
export function overPage(response: ServerResponse, cookies: readonly string[] = []): void {
  send(response, 404, 'en', `<h1>${TEXTS.en.over}</h1><p>${TEXTS.en.overHow}</p><div lang="ar" dir="rtl"><h2>${TEXTS.ar.over}</h2><p>${TEXTS.ar.overHow}</p></div>`, { cookies });
}
