# 0055 — Starting the server, and where demo code lives

Date: 2026-12-25. Work package: WP09.

- `@ameen/server` exports `startServer` and `runServer` and gives itself no hooks: the code of packs is handed in by `tools/serve.mjs`, the command an operator runs (0036).
- **Demo tenants, their sign-in and their site are under `tools/`**, and use the platform's own interfaces as an operator would. Nothing under `packages/` knows of them, so no switch in the product makes a token without an issuer. `--demo` and the seeding refuse production.
- **What production refuses** is checked before anything is opened, and told in one message: a memory store, the mock model, missing signing key or pack keys, the development key, proxies that trust every address.
- **Model routes** come from the file `MODEL_ROUTES`. `MODEL_ENDPOINT` and `MODEL_CREDENTIAL_REF` are refused rather than ignored. `TELEMETRY_EXPORTER=otlp` is refused until there is an exporter (WP15). Since then it works: [0110](0110-telemetry.md).
- **The signing key** is a JSON list of private keys, newest first, made by `tools/make-signing-key.mjs`. Without one a development server makes a key at start and says so.

## Changed after the review of WP09

- **Production must say which proxies stand in front**: addresses, or `none`. Unset was a silent choice that makes every client one address behind a proxy. `none` together with addresses is refused everywhere.
- `tools/serve.mjs` writes `process.loading` before it loads anything else, and has a deadline for the loading as well.
