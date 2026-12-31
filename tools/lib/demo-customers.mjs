/**
 * The identity provider of the demo tenants' customers, for a sign-in that begins in a conversation
 * outside a web page: an authorization endpoint where one chooses who to be, and a token endpoint.
 * It asks for no password and says so. For demonstrations and tests only.
 */
import { cryptoRegistry } from '@ameen/kernel';

const CODE_MS = 60_000;
/** Whom one can be there. */
export const DEMO_CUSTOMERS = Object.freeze(['cust-demo', 'cust-1', 'cust-2']);
/** @param {string} text */
const escaped = (text) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);

/** @typedef {{ readonly tenant: string, readonly redirect: string, readonly state: string, readonly nonce: string, readonly challenge: string }} Wanted */

/**
 * @param {{ token(tenant: string, customer: string, claims?: Record<string, unknown>): string, issuer(tenant: string): Record<string, unknown> }} signIn
 * @param {readonly string[]} tenants
 * @param {string} site where these pages are
 * @param {(title: string, body: string) => string} [page]
 */
export function createCustomerPages(signIn, tenants, site, page = (title, body) => `<!DOCTYPE html><title>${title}</title>${body}`) {
  /** @type {Map<string, Wanted & { readonly who: string, readonly until: number }>} */
  const codes = new Map();
  /** @param {string} tenant */
  const clientOf = (tenant) => String(/** @type {readonly string[]} */ (signIn.issuer(tenant)['audiences'])[0]);
  /** @param {URLSearchParams} query @returns {Wanted | undefined} */
  const wantedOf = (query) => {
    const [redirect = '', state = '', nonce = '', challenge = ''] = ['redirect_uri', 'state', 'nonce', 'code_challenge'].map((name) => query.get(name) ?? '');
    if (!URL.canParse(redirect) || state === '' || nonce === '' || challenge === '' || query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256') return undefined;
    const { hostname, pathname, search } = new URL(redirect);
    const tenant = tenants.find((id) => hostname === `${id}.localhost`);
    return tenant === undefined || query.get('client_id') !== clientOf(tenant) || pathname !== '/v1/whatsapp/callback' || search !== '' ? undefined : { tenant, redirect, state, nonce, challenge };
  };
  const refused = Object.freeze({ status: 400, type: 'text/plain', text: 'this is not a sign-in of the demo customers' });
  return Object.freeze({
    /** The issuer of a tenant's customers, with where they sign in. @param {string} tenant */
    issuer: (tenant) => ({ ...signIn.issuer(tenant), signIn: { clientId: clientOf(tenant), authorizationEndpoint: `${site}/customer`, tokenEndpoint: `${site}/customer/token` } }),
    /** @param {URLSearchParams} query @returns {import('./demo-sign-in.mjs').Reply} */
    choose(query) {
      if (!wantedOf(query)) return refused;
      const hidden = [...query].map(([name, value]) => `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`).join('');
      return { status: 200, type: 'text/html', text: page('Demo sign-in', `<h1>Demo sign-in: choose which customer to be</h1><p><strong>For demonstrations only.</strong> These customers are made up and there is no password.</p><form method="post" action="/customer">${hidden}${DEMO_CUSTOMERS.map((who) => `<p><button name="who" value="${who}">${who}</button></p>`).join('')}</form>`) };
    },
    /** @param {URLSearchParams} form @returns {import('./demo-sign-in.mjs').Reply} */
    chosen(form) {
      const wanted = wantedOf(form);
      const who = DEMO_CUSTOMERS.find((one) => one === form.get('who'));
      if (!wanted || who === undefined) return refused;
      const code = Buffer.from(cryptoRegistry.randomBytes(24)).toString('base64url');
      for (const [old, { until }] of codes) if (until < Date.now()) codes.delete(old);
      codes.set(code, { ...wanted, who, until: Date.now() + CODE_MS });
      const location = new URL(wanted.redirect);
      location.searchParams.set('code', code);
      location.searchParams.set('state', wanted.state);
      return { status: 303, type: 'text/plain', text: '', location: location.href };
    },
    /** The code for a token, once, to whoever knows what the challenge was made of. @param {URLSearchParams} form @returns {import('./demo-sign-in.mjs').Reply} */
    exchange(form) {
      const code = form.get('code') ?? '';
      const found = codes.get(code);
      codes.delete(code);
      if (!found || found.until < Date.now() || form.get('client_id') !== clientOf(found.tenant) || form.get('redirect_uri') !== found.redirect || cryptoRegistry.hash('sha-256', form.get('code_verifier') ?? '').value !== found.challenge) return { status: 400, type: 'application/json', text: '{"error":"invalid_grant"}' };
      return { status: 200, type: 'application/json', text: JSON.stringify({ id_token: signIn.token(found.tenant, found.who, { nonce: found.nonce, name: 'Demo Customer' }), token_type: 'Bearer', expires_in: 3600 }) };
    },
  });
}
