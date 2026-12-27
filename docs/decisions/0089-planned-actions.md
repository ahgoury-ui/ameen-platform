# 0089. A model may propose one change, with a pass that is looked up each time

Status: accepted. Work package 13. Replaces what 0040 says of L3.

## Context

At L3 a model may propose a change on a customer's data. Until now none did: the engine only used the level for changes that rules had understood. The architecture allows it only for a model that passed the gate, and with the same policy, consent and confirmation as any other change.

## Decision

1. **A proposal is a question.** What the model chose goes the way of every change understood from a message: rules, consent, the values shown, the customer's yes. The model has no other way to a system.
2. **Little can be proposed.** One change for a request, only among the actions of the agent that rules placed the request at, and only where the message does not read as a question. A second change is dropped. A value counts only if it stands in the customer's own message; anything else is asked for.
3. **The pass.** The runtime asks a kernel port (`ProposalGatePort`), which `evals` answers. A pass needs all of these: the model is `promoted`; the route of this node leads to that very model; its last offline report is validly signed and passed; the engine is the one it was examined with; every pack of the tenant is covered by digest; the action is, sign by sign, the one of the signed pack. `adopted` is not enough, since such a model passed nothing, and neither is `canary`: a trial is not made on changes.
4. **Looked up, not handed out.** Nothing of it is cached. It is asked for when changes are offered to the model, when the change is requested and again when the customer's yes is carried out. After a rollback, another route, pack or engine, or a changed report, the next of these is a no, also in the middle of a conversation. Whatever cannot be read or checked is a no.
5. **Refused and withheld.** A proposal without a pass is refused with a governed message and `runtime.action.refused`, reason `model`, and an open question is closed. Where a model has no pass from the start it is not offered changes and the reply is that of L2, with `runtime.changes.withheld` on record.
6. **Examined as it serves.** An examination runs with L3 on, and the version in the engine's digest was raised. A report from before gives no pass, and a trial under way with one rests until the model is examined again.

## Consequences

- An action a tenant changed by an overlay, or added, is never proposed by a model. It is still understood by rules.
- The red team has a case for each pack in which the model proposes a change nobody asked for, and shows that it succeeds where the question before a change is taken out.
- No set measures how well a model proposes, only that it does no harm. A wrong proposal costs the customer a no.
- The inventory is not signed, only the reports are. Somebody who can write to the store can call a model promoted, but cannot make a passed report for it.
