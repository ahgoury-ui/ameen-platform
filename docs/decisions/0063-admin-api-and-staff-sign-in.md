# 0063 — The admin API: one table, staff only, and a sign-in the server carries out

Date: 2026-12-25. Work package: WP10.

**One table.** Every endpoint is a row: level, method, path, permission, input, whether it writes, whether it shows personal data. Requests are served from it, `/admin/openapi.json` describes it, the console builds its screens from that description, and the role tests go through it. An endpoint outside it cannot be reached; a row without a permission does not compile, except for "who am I".

**Who and where.**

- The tenant comes from the host name, the person from the token, and both must agree. No request names a tenant, except the platform's own endpoints, which are served at `consoleHost` alone.
- **Staff only.** A customer, an API key, a service or an agent is refused whatever roles it was given. The API keys of a tenant are for its customers' side; an admin API with long-lived secrets would undo the sign-in rules.
- What the caller may do is decided for each request from the roles held at that moment. The console hides what would be refused; it decides nothing.

**Sign-in.** Authorization code with PKCE, carried out by the server. The identity token is kept in a cookie that no script can read (`HttpOnly`, `SameSite=Strict`, `__Host-` and `Secure` except for `*.localhost` outside production) and is verified on every request like one in a header. There is no session store and no refresh. Signing out puts the token's digest on a list until it would have expired. A bearer token in the `Authorization` header is accepted too, for scripts of staff.

- A token over 3800 characters fits no cookie and is refused. Ask the identity provider for fewer claims.
- Signing out here does not sign out at the identity provider.

**Requests of other sites.** A request with a cookie must carry `x-ameen-console: 1`, a header another site cannot send without asking, and for a change the `Origin` of the console itself. `Sec-Fetch-Site`, where a browser sends it, must agree. Redirects of the sign-in carry `state` and `nonce`, bound to the browser by a cookie of their own.

**The page** may run its own two files and nothing else: no inline script or style, no other host, no frame around it, no text turned into markup (`require-trusted-types-for 'script'`).

**Personal data.** Whoever reads the ledger or conversations without the permission to work with people sees them masked: fields that name a person go, and what looks like personal data in any other text is replaced by its kind. The masking is applied to the whole answer, so a new field is masked before anyone thinks of it. Each reading of such an endpoint is on the ledger, masked or not, before the answer is given.

**Refusals.** An endpoint, a tenant or an item that is not there and one that is not yours look the same where knowing would say something. An error carries a code and a sentence, and for staff, where a request was invalid or came too late, what was wrong with it. Never a stack or a secret.

**Staff have their own share** of the places and the rate limits, so a flood of customers does not keep out the person who wants to stop it.

**No framework.** The router is 30 lines over the table; `express` was not needed (0049).
