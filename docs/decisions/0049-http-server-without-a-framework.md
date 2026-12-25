# 0049 — The HTTP server is `node:http`, and the way in has one order

Date: 2026-12-25. Work package: WP09.

**Context.** Rule 5 allows `express` and `ajv`. Neither is installed. The public API has six endpoints, two health checks and the files of the widget.

**Decision.**

- The server uses `node:http`. A map from method and path to a function is all the routing there is. Bodies are read by strict readers in `@ameen/channels` (`body.ts`): an unknown field, a wrong type or a value that is too long refuses the whole body. A tenant, a customer or a time in a body is such an unknown field.
- **One order for every request** (`http/enter.ts`): the address's own limit, the tenant of the host name, the site that asks (`Origin`), the caller's token, the limits of the customer and the tenant, and only then the body, up to `limits.requestBytes`. A body is not read, let alone parsed, before all of that has passed.
- **The tenant comes from the host name alone.** A token is then checked against that tenant's issuers. A host nobody has and a tenant that is not in service get the same words.
- **Sites.** An `Origin` that is neither the tenant's own host nor on the tenant's list is refused with 403 and gets no CORS header. The same list goes into `frame-ancestors` of the widget's page.
- **Forwarded headers** count only from proxies in `TRUSTED_PROXIES`, from the nearest hop outwards.
- **A turn that ran is HTTP 200**, also when it was refused or failed: `status` and `error` say so. Other statuses mean that no turn ran. `error.retryable` means: send the same message again with the same key.
- `openapi.json` is written by hand and served; a test compares its paths with the endpoints.

**Consequences.** No dependency is added. A need for middleware or many routes (the admin API, WP10) may bring `express` in; nothing here stands in the way.
