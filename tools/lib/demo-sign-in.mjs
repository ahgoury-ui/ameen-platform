/**
 * The sign-in page of the demo's staff: an authorization endpoint where one chooses who to be, and
 * a token endpoint that exchanges the code. It asks for no password, so anybody can be anyone, and
 * it says so. The server under it is the real one and treats this issuer like any other.
 */
import { cryptoRegistry } from '@ameen/kernel';
import { CLIENT, CONSOLE_HOST, PLATFORM, PLATFORM_STAFF, TENANT_STAFF } from './demo-staff.mjs';

const CODE_MS = 60_000;
/** @param {string} text */
const escaped = (text) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);

/** @typedef {{ readonly status: number, readonly type: string, readonly text: string, readonly location?: string }} Reply */
/** @typedef {{ readonly tenant: string, readonly operator: boolean, readonly redirect: string, readonly state: string, readonly nonce: string, readonly challenge: string }} Wanted */

/** @param {number} status @param {string} text @returns {Reply} */
const plain = (status, text) => ({ status, type: 'text/plain', text });

/**
 * @param {import('./demo-staff.mjs').DemoStaff} staff
 * @param {readonly string[]} tenants
 * @param {(title: string, body: string) => string} page
 * @param {'http:' | 'https:'} [protocol] how the consoles are reached
 */
export function createStaffPages(staff, tenants, page, protocol = 'http:') {
  /** @type {Map<string, Wanted & { readonly who: string, readonly until: number }>} */
  const codes = new Map();

  /** What a request to sign in asks for, when it is one of the demo's consoles that asks. @param {URLSearchParams} query @param {boolean} operator @returns {Wanted | undefined} */
  const wantedOf = (query, operator) => {
    const [redirect = '', state = '', nonce = '', challenge = ''] = ['redirect_uri', 'state', 'nonce', 'code_challenge'].map((name) => query.get(name) ?? '');
    if (!URL.canParse(redirect) || state === '' || nonce === '' || challenge === '' || query.get('client_id') !== CLIENT || query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256') return undefined;
    const { protocol: given, hostname, pathname, search } = new URL(redirect);
    const tenant = hostname === CONSOLE_HOST ? PLATFORM : tenants.find((id) => hostname === `${id}.localhost`);
    if (given !== protocol || pathname !== '/admin/session/callback' || search !== '' || tenant === undefined || (tenant === PLATFORM && !operator)) return undefined;
    return { tenant, operator, redirect, state, nonce, challenge };
  };

  return Object.freeze({
    /** The page with the people to choose from. @param {URLSearchParams} query @param {boolean} operator @returns {Reply} */
    choose(query, operator) {
      const wanted = wantedOf(query, operator);
      if (!wanted) return plain(400, 'this is not a sign-in of the demo consoles');
      const hidden = [...query].map(([name, value]) => `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`).join('');
      const people = (operator ? PLATFORM_STAFF : TENANT_STAFF).map(({ id, role, does }) => `<li><button name="who" value="${id}">${id}</button> <code>${role}</code> – ${does}</li>`).join('');
      return { status: 200, type: 'text/html', text: page('Demo sign-in', `<h1>Demo sign-in: choose who to be</h1><p><strong>For demonstrations only.</strong> These people are made up and there is no password. Two different people are needed for changes that a second person decides on.</p><form method="post" action="${operator ? '/staff/operator' : '/staff'}">${hidden}<ul style="line-height: 2.5">${people}</ul></form>`) };
    },
    /** Somebody was chosen: back to the console with a code. @param {URLSearchParams} form @param {boolean} operator @returns {Reply} */
    chosen(form, operator) {
      const wanted = wantedOf(form, operator);
      const who = (operator ? PLATFORM_STAFF : TENANT_STAFF).find(({ id }) => id === form.get('who'))?.id;
      if (!wanted || who === undefined) return plain(400, 'this is not a sign-in of the demo consoles');
      const code = Buffer.from(cryptoRegistry.randomBytes(24)).toString('base64url');
      for (const [old, { until }] of codes) if (until < Date.now()) codes.delete(old);
      codes.set(code, { ...wanted, who, until: Date.now() + CODE_MS });
      const location = new URL(wanted.redirect);
      location.searchParams.set('code', code);
      location.searchParams.set('state', wanted.state);
      return { status: 303, type: 'text/plain', text: '', location: location.href };
    },
    /** The code for a token, once, to whoever knows what the challenge was made of. @param {URLSearchParams} form @returns {Reply} */
    exchange(form) {
      const code = form.get('code') ?? '';
      const found = codes.get(code);
      codes.delete(code);
      const verifier = form.get('code_verifier') ?? '';
      if (!found || found.until < Date.now() || form.get('client_id') !== CLIENT || form.get('redirect_uri') !== found.redirect || cryptoRegistry.hash('sha-256', verifier).value !== found.challenge) return { status: 400, type: 'application/json', text: '{"error":"invalid_grant"}' };
      const claims = { nonce: found.nonce };
      const token = found.operator && found.tenant !== PLATFORM ? staff.tokenInside(found.tenant, found.who, claims) : staff.token(found.tenant, found.who, claims);
      return { status: 200, type: 'application/json', text: JSON.stringify({ id_token: token, token_type: 'Bearer', expires_in: 3600 }) };
    },
  });
}
