# 0079 — Which messages may be answered from documents

Date: 2026-12-26. Work package: WP12, after its review. Changes the last decision of [0076](0076-finding-a-passage.md).

**Context.** Documents say what holds for everybody. A message that no pattern placed at an action went to them on some ways without anybody looking what kind of message it was. "Close my safe deposit box" was answered with its price, "I want to book a room for two" with the pool rules, and "has the transfer I sent arrived?" with the time transfers take.

**Decision: one guard, at the only door.** `fromKnowledge` asks it itself, so every strategy and every agent passes it. Three kinds of message never go to documents:

- a request to have something done;
- a report of something that went wrong, a complaint, and danger. "There is a fire" is one, "What do I do in a fire?" is a question;
- a question about what is the customer's own: "my order", "the parcel I ordered", حوالتي. Only a tool can answer it.

In doubt a message is one of these, and the customer is asked what is meant or offered a person. Things named without a verb, as people type them into a search ("opening hours"), are questions.

**Decision: "I found no answer" is said only after looking.** It is said when it was a question and there is at least one document this caller may see. A tenant without documents gets the wording it had before.

**Decision: the packs watch it.** A set `requests` in each pack holds requests, reports and questions about the customer's own beside the pack's documents; a case with `noDocument` fails when it is answered from one. In every set a case that expects an action fails when a document answered instead.

**Consequences.** The guard is a list of ways to speak, in English and Arabic, and knows no others. It errs towards the customer's own: "a card I lost" and "can I get cash for my gift card" are not answered from documents unless they are asked in general terms. "My dog", "my son", "my car" and the like are not counted as own where they stand for themselves, because nothing is kept about them. Before another noun they are: "my car insurance", "my home finance" and "my home address" are the customer's own.
