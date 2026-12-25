# 0045 — What a model is asked, what it is given, and the stub that stands in for it offline

Date: 2026-12-25. Work package: WP08.

- The engine calls a model through `ModelPort.generate` for three things: to classify (one name of a closed list), to choose reads (tool calls among the reads offered), and, where the deployment asks for it, to word an answer. Every call is a step of the record, at temperature 0, inside the tenant's context.
- **System text**: the engine's rules, the packs' rulebook, the language, and "The customer's name is …" with the whole verified name. Never a result and never the customer's text.
- **The customer's name** (decision 0023) comes from the deployment's `customerName`, the tenant's own verified record. It is passed as the one entry of `personalValues` on every call, written whole into the system text, and left out when it has fewer than three characters. Free profile text is never passed. When that source fails for a turn, no model is called in that turn (decision 0044).
- **Tool definitions** carry the packs' `personalFields` and `plainFields`, and no slot that is bound to identity.
- **Offline**, the built-in mock model answers `none` to a classification (it takes the first value of the list, and the engine puts `none` first), calls no tool, and words nothing. With it, everything is decided by rules.
- **The classifier stub** (`@ameen/evals`, labelled "keyword-overlap stub (not a model)") picks the candidate whose description shares most words with the message. Only the evaluation run uses it, only for the branch where rules leave a request open, and the report counts those cases apart. A case decided by the stub says nothing about how a real model would decide.
- A model that fails or times out is treated as no model: the turn goes on by rules and templates.
