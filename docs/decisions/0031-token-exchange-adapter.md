# 0031 — The RFC 8693 token exchange adapter

Date: 2026-12-25. Work package: WP06. Closes the open point 4 of decision 0017.

`createTokenExchanger` is built in `@ameen/action-gateway`, because it needs the outbound guard and secret references, which live here. It has the shape of identity's `TokenExchangePort` and does not import identity: the shape is repeated here, so the package still depends on the kernel alone. A test in `packages/server/tests` registers it with the real identity module. The composition root passes it to `createIdentity({ exchangers: { <name>: exchanger } })`.

- **Where a customer's token is sent is the operator's decision.** Token services are given when the adapter is built: `{ tokenEndpoint, clientId, clientSecretRef?, audiences, tenants? }` by name.
- **A tenant's exchange settings can name a service and add a scope. Nothing else is read from them.** An address in the settings is ignored; a service that is not configured, is for other tenants, or does not serve the audience is `credential_missing`, and nothing is sent.
- The endpoint goes through the outbound guard like any address: public and `https`, or an operator entry; no redirects; 64 KiB; 10 s.
- The request is a form after RFC 8693 (`grant_type`, `subject_token`, `subject_token_type`, `requested_token_type`, `audience`, optional `scope`). The client authenticates with HTTP basic when it has a secret, else sends `client_id`.
- The answer must be a token of type `Bearer` or `N_A`. Lifetime: what the service says, at most an hour; five minutes when it does not say.
- Neither the request nor the answer is put in an error: every failure is `credential_missing` with a reason of ours.

Written from the RFC; **not tried against a real token service**. Client authentication by private key (`private_key_jwt`) and mutual TLS are not built.
