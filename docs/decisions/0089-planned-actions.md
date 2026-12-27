# 0089. A model may propose one change, with a pass that is looked up each time

Status: accepted. Work package 13. Replaces what 0040 says of L3. Point 7 was changed by 0095.

## Context

At L3 a model may propose a change on a customer's data. Until now none did: the engine only used the level for changes that rules had understood. The architecture allows it only for a model that passed the gate, and with the same policy, consent and confirmation as any other change.

## Decision

1. **A proposal is a question.** What the model chose goes the way of every change understood from a message: rules, consent, the values shown, the customer's yes. The model has no other way to a system.
2. **Little can be proposed.** One change for a request, only among the actions of the agent that rules placed the request at, and only where the message does not read as a question. A second change is dropped. A message is only taken apart where rules place every piece of it, so there is never more than one such request in it.
3. **The model gives no value.** A text or a figure must stand in the customer's message, and a figure must stand there whole, with no other currency beside it than the one the action counts in (0092). A choice, a day or a moment must be what the engine itself reads in that message, also "tomorrow" and its Arabic forms; where it reads none, or two, there is none. A yes is only ever an answer to a question. Whatever is left out is asked for if it is needed, and is otherwise missing on the card. The message is what the customer typed or pressed: text of documents and pictures goes to the knowledge base and is never part of it.
4. **The pass.** The runtime asks a kernel port (`ProposalGatePort`), which `evals` answers. A pass needs all of these: the model is `promoted`; the route of this node leads to that very model; its last offline report is validly signed and passed; the engine is the one it was examined with; every pack of the tenant is covered by digest; the action is, sign by sign, the one of the signed pack. `adopted` is not enough, since such a model passed nothing, and neither is `canary`: a trial is not made on changes.
5. **Looked up, not handed out.** Nothing of it is cached. It is asked for when changes are offered to the model, when the change is requested and again when the customer's yes is carried out. After a rollback, another route, pack or engine, or a changed report, the next of these is a no, also in the middle of a conversation. Whatever cannot be read or checked is a no.
6. **Who chose is part of the request.** Every form in which a request is kept says whether rules or a model chose it, and with which pass. It is required by the types, and the gate refuses a change that does not say so. A path that forgets it cannot send a model's change as if rules had made it.
7. **Withheld and refused.** Where no model has a pass, changes are not offered. Where one has, but another answered, on trial or standing in, its proposal becomes a name without values, and the customer is asked whether they want that change (0095; before it, the message was put to a model once more with reads alone). In both cases the customer gets the reply of L2, with no word of a refusal, and `runtime.changes.withheld` is on record. A pass that is lost after the customer was asked is a refusal: a governed message, `runtime.action.refused` with the reason `model`, and the question is closed.
8. **Examined as it serves.** An examination runs with L3 on, and the version in the engine's digest was raised. A report from before gives no pass, and a trial under way with one rests until the model is examined again.

## Consequences

- A question that was open while the servers were brought to this version does not say who chose it. An answer to it that would lead to a change, a yes or a value, is refused once with a governed message and on record, and the question is closed. A read goes on.
- The cache of the model gateway keeps no answer to a call with tools, so no kept proposal can pass for that of another model.
- An action a tenant changed by an overlay, or added, is never proposed by a model. It is still understood by rules.
- The red team has a case for each pack in which the model proposes a change nobody asked for, and shows that it succeeds where the question before a change is taken out.
- No set measures how well a model proposes, only that it does no harm. A wrong proposal costs the customer a no.
- The inventory is not signed, only the reports are. Somebody who can write to the store can call a model promoted, but cannot make a passed report for it.
