# 0021 — Model providers: mappings, streams, structured output

Date: 2026-12-25. Work package: WP05.

## Mappings, not clients

A provider family is a pure mapping: call → HTTP body, answer → `ProviderReply`. Sending, credentials, retries, privacy and budgets are in one place around it (`providers/backend.ts`, `call/`). Families: `openai-compatible`, `azure-openai` (the same format with another path and header), `anthropic`, `google`, `mock`. Models, addresses, interface versions, regions and prices are only in configuration.

- `generate` and `stream` are one code path: `generate` reads the same generator to its end.
- Tool names are changed to `[A-Za-z_][A-Za-z0-9_-]{0,63}` and back per call, for every family: `orders.cancel` is not a name every provider accepts, and Google refuses one that begins with a digit or a hyphen. Call ids are replaced by `call_1`, `call_2`, …; ids given to the caller come from the id generator.
- Tool results go in the place each format has for them, never into system or user text. Google wants an object, so a result is wrapped as `{ result: … }`.
- A returned call must name an offered tool and have a plain object as arguments (`null` is not one). There are at most 64 calls in an answer, streamed or not, and an answer may be nested 64 deep. **Arguments are not checked against the tool's schema here**; WP06 owns that check. An answer that was cut off (`length`) or filtered has no tool calls.
- An answer that names an unknown finish reason, ends early, holds an error event or is not JSON is `unavailable` with `model_output_invalid`. OpenAI and Google streams have ended when a finish reason was seen, Anthropic's when `message_stop` was.
- `filtered` is an answer, not a failure: another provider is not asked to say what one declined to say. 401, 403 and every other 4xx do go on to the next permitted provider, so a request that one provider finds malformed is seen by the next as well.

| Answer | Code | Reason | Next |
|---|---|---|---|
| 401, 403 | `credential_missing` | `credential_refused` | the kept secret is dropped and the request made once more, then the next route |
| 429 | `rate_limited` | `provider_rate_limited` | again on the route after a pause, then the next route |
| 408, 504 | `timeout` | `provider_timeout` | next route |
| other 5xx | `unavailable` | `provider_unavailable` | again, then next route |
| other 4xx | `validation_failed` | `provider_refused_request` | next route |
| redirect | `unavailable` | `redirect_refused` | next route |

Nothing a provider writes in an error is passed on, stored or logged: such texts can repeat the prompt or the key.

## What a family takes

What differs between models is a feature of the route. The defaults are on the careful side; a route can state otherwise.

| | `maxTemperature` | `maxStops` | `outputWithTools` |
|---|---|---|---|
| `openai-compatible`, `azure-openai` | 2 | 4 | yes |
| `anthropic` | 1 | 4 | yes |
| `google` | 2 | 5 | no |
| `mock` | 2 | 8 | yes |

- A temperature above the maximum is **lowered** to it: it is a wish about style. With `temperature: false` it is left out.
- More stop texts than `maxStops`, or a schema together with tools where that is not possible, leave the route out **before** the call (`missing_feature`; `no_capable_route` when no other is left), because the answer would mean something else without them. `maxStops: 0` is for models that refuse stop texts.
- **All of these figures are from knowledge of the documentation and were not tried.** Least certain: Anthropic's limit on stop texts (none is known; 4 is caution), and which Google models take a schema with tools.

## Structured output

`features.schema` of a route: `strict` (the provider is given the schema), `json` (it only promises JSON; the schema goes into the instructions), `none`. In every case the gateway checks the answer itself.

The check is our own (`schema.ts`), for a subset of JSON Schema. `ajv` is on the list of permitted dependencies but is not installed; adding it was not worth it for this: it compiles schemas to code, and `pattern` from a pack could be made to run for ever. A keyword outside the subset is refused **before** the call (`validation_failed`). The action gateway (WP06) may still decide for `ajv` for arguments.

## Where the wire formats come from

No request was made to a live service. In `packages/model-gateway/tests/fixtures/` each case has its origin:

- **From the earlier in-house adapter:** the plain chat request and answer of the OpenAI-compatible format and of Azure, without streaming.
- **By hand, from knowledge of the documentation:** everything else — tools, schemas, all streams, embeddings, and all of Anthropic and Google.

Before a family is used in production, it needs an exchange with the live service, and one recorded exchange per case should replace the hand-written one. The same holds for each sign-in to a secret store (0024). Least certain: Google's `parametersJsonSchema` and `responseJsonSchema` field names and its batch embedding body; whether an OpenAI-compatible server accepts `stream_options` (`streamUsage: false` turns it off) and `max_completion_tokens` (`maxTokensField`).

## Left open

- `ModelPort` has no place for a provider's own thinking blocks or signatures. They are dropped. A model that insists on getting them back between tool calls cannot be used for multi-step tool use through this port.
- Newer Anthropic interface versions refuse `temperature` and forced tool choice. Such a route is configured with `features: { temperature: false, forcedTools: false }`; the temperature is then left out, and a call that forces a tool does not use the route.
- A value that was a number is put back as a number. Where the schema of the answer wants text there, the answer is `model_output_invalid`.
- Google's embedding answer has no token counts, so the reservation stays as the use.
- Writing to a provider's prompt cache is counted at the plain input price.
