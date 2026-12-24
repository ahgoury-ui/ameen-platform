# 0021 — Model providers: mappings, streams, structured output

Date: 2026-12-25. Work package: WP05.

## Mappings, not clients

A provider family is a pure mapping: call → HTTP body, answer → `ProviderReply`. Sending, credentials, retries, privacy and budgets are in one place around it (`providers/backend.ts`, `call/`). Families: `openai-compatible`, `azure-openai` (the same format with another path and header), `anthropic`, `google`, `mock`. Models, addresses, interface versions, regions and prices are only in configuration.

- `generate` and `stream` are one code path: `generate` reads the same generator to its end.
- Tool names are changed to `[A-Za-z0-9_-]{1,64}` and back per call, because `orders.cancel` is not a name every provider accepts. Call ids are replaced by `call_1`, `call_2`, …; ids given to the caller come from the id generator.
- Tool results go in the place each format has for them, never into system or user text. Google wants an object, so a result is wrapped as `{ result: … }`.
- A returned call must name an offered tool and have an object as arguments. An answer that was cut off (`length`) or filtered has no tool calls.
- An answer that names an unknown finish reason, ends early, holds an error event or is not JSON is `unavailable` with `model_output_invalid`. OpenAI and Google streams have ended when a finish reason was seen, Anthropic's when `message_stop` was.
- `filtered` is an answer, not a failure: another provider is not asked to say what one declined to say.

| Answer | Code | Reason | Next |
|---|---|---|---|
| 401, 403 | `credential_missing` | `credential_refused` | the kept secret is dropped and the request made once more, then the next route |
| 429 | `rate_limited` | `provider_rate_limited` | again on the route after a pause, then the next route |
| 408, 504 | `timeout` | `provider_timeout` | next route |
| other 5xx | `unavailable` | `provider_unavailable` | again, then next route |
| other 4xx | `validation_failed` | `provider_refused_request` | next route |
| redirect | `unavailable` | `redirect_refused` | next route |

Nothing a provider writes in an error is passed on, stored or logged: such texts can repeat the prompt or the key.

## Structured output

`features.schema` of a route: `strict` (the provider is given the schema), `json` (it only promises JSON; the schema goes into the instructions), `none`. In every case the gateway checks the answer itself.

The check is our own (`schema.ts`), for a subset of JSON Schema. `ajv` is on the list of permitted dependencies but is not installed; adding it was not worth it for this: it compiles schemas to code, and `pattern` from a pack could be made to run for ever. A keyword outside the subset is refused **before** the call (`validation_failed`). The action gateway (WP06) may still decide for `ajv` for arguments.

## Where the wire formats come from

No request was made to a live service. In `packages/model-gateway/tests/fixtures/` each case has its origin:

- **From the earlier in-house adapter:** the plain chat request and answer of the OpenAI-compatible format and of Azure, without streaming.
- **By hand, from knowledge of the documentation:** everything else — tools, schemas, all streams, embeddings, and all of Anthropic and Google.

Before a family is used in production, one recorded exchange per case should replace the hand-written one. Least certain: Google's `parametersJsonSchema` and `responseJsonSchema` field names and its batch embedding body; whether an OpenAI-compatible server accepts `stream_options` (`streamUsage: false` turns it off) and `max_completion_tokens` (`maxTokensField`).

## Left open

- `ModelPort` has no place for a provider's own thinking blocks or signatures. They are dropped. A model that insists on getting them back between tool calls cannot be used for multi-step tool use through this port.
- Newer Anthropic interface versions refuse `temperature` and forced tool choice. Such a route is configured with `features: { temperature: false, forcedTools: false }`; the temperature is then left out, and a call that forces a tool does not use the route.
- Google's embedding answer has no token counts, so the reservation stays as the use.
- Writing to a provider's prompt cache is counted at the plain input price.
