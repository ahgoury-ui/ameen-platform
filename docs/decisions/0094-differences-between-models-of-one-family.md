# 0094. What models of one family take differently is said for the route

Status: accepted. Work package 13, part C.

## Context

The public documentation of the providers was read on 27 December 2026. In the chat-completions format of OpenAI, reasoning models reject `max_tokens` and take `max_completion_tokens`. For GPT-5.4, `temperature` is accepted only at the effort `none`; for its mini model nothing is said. `reasoning_effort` is `none` by default there. According to reports of users, tools together with another effort are refused in this format. OpenRouter takes `max_tokens` and an object `reasoning` with the effort in it. The current Claude models refuse a temperature and a forced tool, and think at a medium effort unless told otherwise. What a model thinks counts as output, and the engine allows 800 tokens for an answer.

## Decision

1. A route's `features` can say `maxTokensField`, which goes before what the provider's entry says, `effort`, and `effortField` (`reasoning_effort`, or `reasoning.effort` for the object). In the messages format the effort goes into `output_config`.
2. Nothing is sent that a route does not say, so that a route of before is the same model for the gate as it was: these settings are part of its fingerprint only where they are given.
3. A setting that a kind of provider cannot be told is a mistake in the configuration.
4. The routes in `tools/real-models.json` say `none` for the GPT mini model and `low` for the Claude models: most calls choose one name from a list.

## Consequences

- None of this was tried against a live service. The first sample does that; a refused request shows as "the provider refused the request (400)" and costs nothing.
- An answer cut at its longest is counted in the report. If there are many, the effort is too high for 800 tokens.
