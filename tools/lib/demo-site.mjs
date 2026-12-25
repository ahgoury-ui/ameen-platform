/**
 * The site of a demo tenant, as its own web server would be: one page per tenant with the script tag
 * of the widget, and a sign-in that gives a token for a made-up customer. For demonstrations only.
 */
import { createServer } from 'node:http';
import { DEMO_TENANTS, createDemoSignIn, seedDemoTenant } from './demo.mjs';

const CUSTOMER = 'cust-demo';

/** @param {string} title @param {string} body */
const page = (title, body) => `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="font: 1rem/1.5 system-ui, sans-serif; margin: 2rem">
${body}
</body>
</html>
`;

/** @param {string} tenant @param {number} port the port of the API */
const tenantPage = (tenant, port) => page(tenant, `<h1>${tenant}</h1>
<p>A page of this demo tenant. The chat is the button in the corner.</p>
<p><button id="in">Sign in as ${CUSTOMER}</button> <button id="out">Sign out</button> <a href="/">Other tenants</a></p>
<script src="http://${tenant}.localhost:${port}/widget.js" async></script>
<script>
document.getElementById('in').onclick = () => ameenChat.signIn(async () => (await fetch('/token/${tenant}', { method: 'POST' })).text());
document.getElementById('out').onclick = () => ameenChat.signOut();
</script>`);

/**
 * Makes the demo tenants and starts the site.
 * @param {import('@ameen/server').PlatformServer} server
 * @param {number} port
 */
export async function startDemo({ modules, address }, port) {
  const signIn = createDemoSignIn();
  const tenants = /** @type {(keyof typeof DEMO_TENANTS)[]} */ (Object.keys(DEMO_TENANTS));
  const site = createServer((request, response) => {
    const [, first = '', second = ''] = (request.url ?? '').split('/');
    /** @param {number} status @param {string} type @param {string} text */
    const answer = (status, type, text) => void response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }).end(text);
    if (request.method === 'POST' && first === 'token' && tenants.some((tenant) => tenant === second)) return answer(200, 'text/plain', signIn.token(second, CUSTOMER));
    if (request.method === 'GET' && first === '') return answer(200, 'text/html', page('Demo tenants', `<h1>Demo tenants</h1><ul>${tenants.map((tenant) => `<li><a href="/${tenant}">${tenant}</a></li>`).join('')}</ul>`));
    if (request.method === 'GET' && tenants.some((tenant) => tenant === first)) return answer(200, 'text/html', tenantPage(first, address.port));
    return answer(404, 'text/plain', 'not found');
  });
  await new Promise((resolve, reject) => {
    site.once('error', reject);
    site.listen(port, '127.0.0.1', () => resolve(undefined));
  });
  // The site ends with the server.
  site.unref();
  const bound = site.address();
  const own = typeof bound === 'object' && bound ? bound.port : port;
  const url = `http://localhost:${own}`;
  for (const tenant of tenants) await seedDemoTenant(modules, { tenant, pack: DEMO_TENANTS[tenant], signIn, origins: [url] });
  return { url, port: own };
}
