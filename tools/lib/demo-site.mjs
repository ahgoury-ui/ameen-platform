/**
 * The site of a demo tenant, as its own web server would be: one page per tenant with the script tag
 * of the widget, a sign-in that gives a token for a made-up customer, and one for made-up staff of
 * the consoles. Below /systems/ are two made-up systems to connect. For demonstrations only. It is there before the server, whose settings name it.
 */
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { DEMO_TENANTS, createDemoSignIn, seedDemoTenant } from './demo.mjs';
import { seedDemoKnowledge } from './demo-knowledge.mjs';
import { createDemoCalls } from './demo-calls.mjs';
import { createStaffPages } from './demo-sign-in.mjs';
import { CONSOLE_HOST, createDemoStaff } from './demo-staff.mjs';
import { SIGN_UP_HOST, createDemoSignUp } from './demo-sign-up.mjs';
import { createDemoSystems } from './demo-systems.mjs';
import { createDemoWhatsApp } from './demo-whatsapp.mjs';

const CUSTOMER = 'cust-demo';
const MAX_FORM = 16_384;

/** @param {string} title @param {string} body @param {string} [language] what the tag of the page says */
const page = (title, body, language = 'lang="en"') => `<!DOCTYPE html>
<html ${language}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="font: 1rem/1.5 system-ui, sans-serif; margin: 2rem">
${body}
</body>
</html>
`;

const WORDS = {
  en: { tag: 'lang="en"', about: 'A page of this demo tenant. The chat is the button in the corner.', in: `Sign in as ${CUSTOMER}`, out: 'Sign out', others: 'Other tenants' },
  ar: { tag: 'lang="ar" dir="rtl"', about: 'صفحة لهذا المستأجر التجريبي. المحادثة هي الزر في الزاوية.', in: `الدخول باسم <bdi>${CUSTOMER}</bdi>`, out: 'تسجيل الخروج', others: 'المستأجرون الآخرون' },
};

/** The language of the page is the one the chat begins in. @param {string} tenant @param {number} port the port of the API @param {typeof WORDS['en']} words */
const tenantPage = (tenant, port, words) => page(tenant, `<h1>${tenant}</h1>
<p>${words.about}</p>
<p><button id="in">${words.in}</button> <button id="out">${words.out}</button> <a href="/">${words.others}</a></p>
<script src="http://${tenant}.localhost:${port}/widget.js" async></script>
<script>
document.getElementById('in').onclick = () => ameenChat.signIn(async () => (await fetch('/token/${tenant}', { method: 'POST' })).text());
document.getElementById('out').onclick = () => ameenChat.signOut();
</script>`, words.tag);

/** @param {readonly string[]} tenants @param {number} port @param {string} site @param {boolean} phones @param {boolean} calls @param {boolean} trials */
const homePage = (tenants, port, site, phones, calls, trials) => page('Demo tenants', `<h1>Demo tenants</h1>
<ul>${tenants.map((tenant) => `<li><a href="/${tenant}">${tenant}</a> (<a href="/${tenant}?lang=ar" lang="ar">بالعربية</a>) – <a href="http://${tenant}.localhost:${port}/admin">its console</a>${phones ? `, <a href="/phone/${tenant}">a telephone with WhatsApp</a>` : ''}${calls ? `, <a href="/call/${tenant}">a telephone call</a>` : ''}</li>`).join('')}</ul>
<p><a href="http://${CONSOLE_HOST}:${port}/admin">The console of the platform's operator</a></p>
${trials ? `<h2>A trial of one's own</h2>
<p><a href="http://${SIGN_UP_HOST}:${port}/sign-up">The page on which anybody makes one</a>. No letter is sent: <a href="/letters">here are the letters</a>.</p>` : ''}
<p>Whoever signs in to a console here is made up, and chosen from a list.</p>
<h2>Two systems to connect</h2>
<p>Sign in to the console of demo-shop as demo-admin, open <em>Connect a system</em>, and give one of these. A second person, demo-admin-2, approves it.</p>
<ul>
<li>An API described by an OpenAPI document: <code>${site}/systems/deliveries/openapi.json</code>, served at <code>${site}/systems/deliveries</code></li>
<li>A tool server (MCP): <code>${site}/systems/points</code></li>
</ul>
<h2>Questions to try</h2>
<p>Each tenant has a few invented documents. Ask demo-shop <q>How long are gift cards valid?</q>, <q>Do you wrap gifts?</q> or, signed in as a member, <q>When do members see the winter collection?</q> Its console shows them under <em>Knowledge</em>.</p>
<p><a href="/systems/changes">Every change that reached them</a></p>`);

/** @param {import('node:http').IncomingMessage} request @returns {Promise<URLSearchParams>} */
async function formOf(request) {
  let text = '';
  for await (const part of request.setEncoding('utf8')) {
    text += part;
    if (text.length > MAX_FORM) throw new Error('the form is too large');
  }
  return new URLSearchParams(text);
}

/** @typedef {{ readonly host: string, readonly key: string, readonly cert: string }} Outside where a server on another machine finds the site, and its certificate */

/** The site ends with the server. @param {import('node:http').RequestListener} listener @param {number} port @param {string} address @param {Outside} [outside] @returns {Promise<number>} the port */
async function listenAt(listener, port, address, outside) {
  const site = outside ? createSecureServer({ key: outside.key, cert: outside.cert }, listener) : createServer(listener);
  await new Promise((resolve, reject) => {
    site.once('error', reject);
    site.listen(port, address, () => resolve(undefined));
  });
  site.unref();
  const bound = site.address();
  return typeof bound === 'object' && bound ? bound.port : port;
}

/** @param {(request: import('node:http').IncomingMessage) => Promise<import('./demo-sign-in.mjs').Reply>} answer @returns {import('node:http').RequestListener} */
const replying = (answer) => (request, response) => {
  answer(request).catch(() => ({ status: 400, type: 'text/plain', text: 'not a usable request', location: undefined })).then(({ status, type, text, location }) => {
    response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...(location === undefined ? {} : { location }) }).end(text);
  });
};

/**
 * Opens the site. `settings` are what the server must be started with, `seed` makes the tenants once it runs.
 * @param {number} port
 * @param {Outside} [outside] for a server that is not on this machine: the consoles are then reached over TLS as well
 * @param {{ readonly whatsapp?: boolean, readonly calls?: boolean | 'telnyx', readonly signUp?: boolean, readonly packsOf?: Readonly<Record<string, string>> }} [more] `packsOf`: the demo tenants, each with its pack; `whatsapp`: with a telephone that writes to the tenants; `calls`: with one that calls them, of Vonage or as said; `signUp`: with a page on which anybody makes a trial, and one that shows its letters; for a server on this machine that is given `environment`
 */
export async function openDemoSite(port, outside, { whatsapp = false, calls = false, signUp = false, packsOf = DEMO_TENANTS } = {}) {
  const signIn = createDemoSignIn();
  const tenants = Object.keys(packsOf);
  /** @type {ReturnType<typeof createStaffPages>} */
  let pages;
  /** @type {ReturnType<typeof createDemoWhatsApp> | undefined} */
  let phones;
  const line = calls ? createDemoCalls({ tenants, telnyx: calls === 'telnyx' }) : undefined;
  const systems = createDemoSystems();
  const trials = signUp ? await createDemoSignUp(page) : undefined;
  let [api, base] = [0, ''];
  /** @param {import('node:http').IncomingMessage} request @returns {Promise<import('./demo-sign-in.mjs').Reply>} */
  const answer = async (request) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
    const [first = '', second = ''] = pathname.slice(1).split('/');
    const at = `${request.method} ${pathname}`;
    const system = await systems.answer(request, base);
    if (system) return system;
    const phone = await phones?.answer(request);
    if (phone) return phone;
    const other = (await line?.answer(request)) ?? (at === 'GET /letters' ? await trials?.letters() : undefined);
    if (other) return other;
    /** @param {string} text */
    const html = (text) => ({ status: 200, type: 'text/html', text });
    if (at === 'POST /staff/token') return pages.exchange(await formOf(request));
    if (at === 'GET /staff' || at === 'GET /staff/operator') return pages.choose(searchParams, second === 'operator');
    if (at === 'POST /staff' || at === 'POST /staff/operator') return pages.chosen(await formOf(request), second === 'operator');
    if (request.method === 'POST' && first === 'token' && tenants.some((tenant) => tenant === second)) return { status: 200, type: 'text/plain', text: signIn.token(second, CUSTOMER, { groups: ['members'] }) };
    if (at === 'GET /') return html(homePage(tenants, api, base, phones !== undefined, calls !== false, trials !== undefined));
    if (request.method === 'GET' && second === '' && tenants.some((tenant) => tenant === first)) return html(tenantPage(first, api, searchParams.get('lang') === 'ar' ? WORDS.ar : WORDS.en));
    return { status: 404, type: 'text/plain', text: 'not found' };
  };
  const listener = replying(answer);
  const own = await listenAt(listener, port, outside ? '0.0.0.0' : '127.0.0.1', outside);
  // `localhost` stands for both addresses, and the server asks at the first it is given. A machine without IPv6 has only the other.
  if (!outside) await listenAt(listener, own, '::1').catch(() => own);
  const url = outside ? `https://${outside.host}:${own}` : `http://localhost:${own}`;
  base = url;
  const staff = createDemoStaff(url);
  pages = createStaffPages(staff, tenants, page, outside ? 'https:' : 'http:');
  if (whatsapp) phones = createDemoWhatsApp({ signIn, tenants, site: url, page });
  return Object.freeze({
    url,
    environment: { ...phones?.environment, ...line?.environment },
    port: own,
    signIn,
    /** The operator's settings: where its console is, who its staff are, and that this site may be asked for a token. */
    settings: { consoleHost: CONSOLE_HOST, platformIssuers: [staff.platformIssuer()], outbound: [{ origin: url }], ...phones?.settings, ...line?.settings, ...trials?.settings },
    /** @param {Pick<import('@ameen/server').PlatformServer, 'modules' | 'address'>} server */
    async seed({ modules, address }) {
      api = address.port;
      for (const [tenant, pack] of Object.entries(packsOf)) {
        const people = await seedDemoTenant(modules, { tenant, pack, signIn: phones?.signIn ?? signIn, staff, origins: [url] });
        await seedDemoKnowledge(modules, { tenant, pack, people });
      }
      for (const one of [phones, line]) await one?.open({ modules, address });
      await trials?.open(address.port, staff);
    },
  });
}
