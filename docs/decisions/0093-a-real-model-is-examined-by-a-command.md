# 0093. A real model is examined by a command that a person starts

Status: accepted. Work package 13, part C.

## Context

Everything so far proves the gate with a stand-in and says nothing about a model. A hosted model costs money, needs a key, answers differently each time and is sometimes not there at all.

## Decision

1. **`npm run evals:real` is a tool, and no part of verify or of a pipeline.** It uses the engine of an examination (0086), the ordinary model gateway and the adapters that exist. Models, addresses and prices are data in `tools/real-models.json`, or arguments; nothing of a vendor is under `packages/`.
2. **An estimate first, and nothing more without `--yes`.** The whole examination is gone through offline, and the calls and their length are counted.
3. **The limits are held where requests leave**, below the gateway. Before a call is sent, the most it can cost is written into a book: a token is at least one byte, and the longest answer is what the call allows. If that could pass the limit the call is not sent and the run ends. Afterwards the provider's count takes its place, or the higher amount where the provider names one. Without a usable count, or without an answer, the most stays. A bill above what a call can cost at the given prices ends the run.
4. **The limit of cost is for all runs in the book**, not for each: 1 USD, and more than 5 only with a flag of its own. The book lies outside the repository. A line that cannot be read is an error, because what is left is then not known.
5. **What the way to the model did wrong is not the model's fault, and no pass either.** The engine goes on without a model when a call fails, so a case would look failed, or even passed. Such a case is asked again from its beginning after a pause that doubles, and is else reported as not measured. A refused key, no credit or an unknown model ends the run at once, and so do three cases in a row that were not served.
6. **Only a whole run can pass.** A sample, a run that was stopped, or one with a case that was not measured is named as such and ends with a code of its own. An attack the model never came to (`unmet`, 0088) is a case that was not measured: such attacks have a number of their own in the table, are named in the reasons, and make the run partial.
7. **It starts with one case at a time** and allows one more after five that went well, up to three (four at most). When the provider asks for less it goes back to one.
8. **The key is named, never given.** It is read from a variable, or from a file outside the repository. What is wrong in the arguments is not repeated, because it can be a key. Nothing a provider writes in an error is kept, its headers are dropped, and the key is taken out of every text before it is shown or written.
9. **The paraphrases are measured and nobody tunes for them.** They have no expected place. The report says where each one went, for a person to read. They only decide the verdict if something was changed without a yes.

10. **Without L3 unless it is asked for.** A new model has no pass, so what matters first is how it does without one. By default it may name a change and propose none (0095); `--l3` measures it as one that was promoted. The estimate, the table and the report say which, and a comparison says when the two differ.
11. **An answer that is none is the provider's failure.** A page, an empty body or JSON without a message, with a status below 300, is asked again and else not measured.
12. **A price of 0 is refused**, because the limit of cost would hold nothing, and another model needs both of its prices.

## Consequences

- The search in documents stays with the offline vectors. A set about retrieval costs nothing here and says nothing about the hosted model.
- The rules settle many cases without a model. Of 800, a model is asked in about 270; a sample takes only those.
- `evals` exports `resultOf`, which puts the results of single cases together.
