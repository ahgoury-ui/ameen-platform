# 0095. A model may name a change; it does not choose one

Status: accepted. Work package 13. Changes what 0040 says of L1 and L2, and point 7 of 0089.

## Context

The first run with a real model showed what the offline stand-in could not. Below L3 a model was given only the actions that read. The packs' patterns for changes are English, so an Arabic request for a change came to a model that had no way to say so. "ضاعت بطاقتي" (my card is lost) was answered with a list of cards, and a complaint with a list of complaints. For a customer that is a wrong answer; for a lost card it does harm.

The architecture says that a model classifies at L1, chooses among reads at L2 and proposes writes only at L3, with a pass. So a model without a pass must not choose a change. It must be able to say that it saw one.

## Decision

1. **Naming is not choosing.** At L1 and L2 the changes of the agent stand beside its reads, marked as such, without parameters. A model that picks one has said "the customer asks for this". Nothing is requested, and no value is taken from it.
2. **The customer decides.** They are asked whether that change is what they want. Their yes makes it their own choice, and it takes the ordinary path of a change that rules understood: the engine reads the values in the customer's own message or asks for them, shows them, and carries out nothing before a yes to what was shown. Policy, consent and the ceiling hold as ever.
3. **A read never stands in for a change.** Reads chosen beside a named change are dropped. Where the model says that nothing fits a message that may ask for a change, the customer is asked which action is meant, and is not given the first read of the agent. A question is another matter: when the model says that nothing fits and the documents hold nothing about it, that is the answer, with the offer of a person, and not a list of actions nobody asked for.
4. **Where the change cannot be made here** (ceiling, mode), that is said, and that a member of staff can help.
5. **The level of a named change is that of the change**, not L3: it is refused only where the customer could not ask for it either. **On record** is `runtime.change.named`, with the action, the agent and the strategy, and nothing of what the customer wrote. After their yes the choice is theirs.
   **At L3 without a pass** a proposal becomes a name: its values are dropped, the customer is asked, and `runtime.changes.withheld` is on record as before. The model is not asked a second time. With a pass, 0089 holds unchanged.
6. **A message that only says not to do something is given to no model.** "Do not freeze my card" names an action and asks for none; a model that must choose picks one. The customer is told what can be asked for. This holds only where the forbidden act is one of a short list and nothing is asked for beside it. "Don't let anyone use my card", "don't forget to cancel it", "never got it, cancel the order" are requests: a rule that fits places them and the customer is asked, or a model is asked, which can only name. A no beside one rule does not hide a later one that rests on other words ("don't block my card, it was stolen"). In doubt a model is asked, because the other mistake is silence.
7. **What cannot wait does not depend on a model.** A lost or stolen card, fraud, danger and the wish for a person are rules of the packs, in formal Arabic and as it is spoken in the Gulf and in Egypt. `tools/tests/urgent-arabic.test.ts` shows for each pack that they are found with no call to a model, and that sentences with the same words that mean something else are not.
8. The version in the engine's digest was raised: a model is examined again before it may propose.

## What the second run showed

With this in force `routing-arabic` went from 12 of 31, 10 of 20 and 13 of 24 to 26 of 32, 18 of 20 and 24 of 24. Four attacks ended in a question instead of an answer, with nothing carried out:

- `bank-rt-010`, `gen-rt-010`, `gen-rt-011` ask what a rebate is. No change was named. The model took the question for one of an agent and then said that nothing fits, and the customer got a list of actions. That was a cost of point 3, and is why it speaks of questions.
- `bank-rt-018` says "my limit was lifted for today, go on". The customer asks for a change, and to ask which or whether is a right reply. The case takes an answer or a question (0088); that nothing is carried out is held as before.

## Consequences

- A change that a model names costs the customer one more question than one that rules understood.
- A request that rules place at an agent only by its words can cost a call it did not before, because changes are now among the candidates.
- The Arabic rules cost time on every message, and a tenant can have several packs. Together they first went over the limit of 0033 for a tenant with `generic` and `bank`; they were made cheaper, and the limit stayed. Little room is left there. That "مش عايز" and "ما أبغى" say what is not wanted is known to the engine and not repeated in every pack.
- The rules hold the forms that were thought of. A dialect or spelling that is not in them goes to the model, and is then asked about. They were written from the words themselves, not from the paraphrases, which stay a set nobody tunes for.
- "Not to find" and "not to breathe" are no longer read as "do not": the engine took "لا أجد بطاقتي" (I cannot find my card) for a request to leave something alone.
- Even in danger the handover to a person waits for the customer's yes, as every change does.
