# 0072 — What a draft may take over from the pack

Date: 2026-12-26. Work package: WP11.

**Decision: phrases stand behind the pack.** What a tenant says customers say would otherwise take requests from the pack, and no list of common words is complete in any language: «بطاقتي» takes «أبغى أوقف بطاقتي».

- A rule of an overlay may carry `after`. With `patterns` it is asked only when neither a rule nor a pattern of the packs has found an action; with `rules` it is asked after every rule of the packs and before the patterns. Without `after` it is where it was, before the pack's own rules that are not locked. The wizard always writes one.
- A phrase gets `patterns`, unless the patterns take the very words of it for an action already; then it gets `rules`. Behind the patterns alone the wizard would be useless for many real wishes: the patterns of the generic pack take "my points" for the profile.
- A phrase that a rule of a pack answers is refused (`phrase_answered`): it would never be asked.
- A phrase of nothing but common words is still refused (`phrase_common`), in Arabic as well. The order protects only what the pack recognises, and the packs recognise little Arabic. An Arabic word is compared without its article, its endings and its spelling variants, and with the requests and the titles of the pack in both languages.
- The plain requests a pack brings in its evaluation sets for routing, and the phrases themselves, are asked twice, as things are and as they would be. Each that goes elsewhere is named to whoever drafts and to whoever approves. It is not refused: replacing an action of the pack by one's own is a fair wish.
- The same is said for a change of an overlay by hand (`moves` in the answer of `POST /overlays/changes`).

**Decision: Arabic is measured apart.** Each pack has a set `routing-arabic` with requests as customers write them, in dialect too. Without a model the packs reach 1 of 20 (generic), 1 of 24 (hospitality) and 4 of 32 (bank). That is the baseline, and the thresholds of the other sets are as they were. Better Arabic patterns are work on the packs.

**Decision: rules.** A tenant without a rule set of its own is refused every action. The wizard has to write one, and it can take over the rules of one pack only. With several packs it refuses (`rules_of_several_packs`) until a first rule set is in force.

- `GET /policy-start` gives what to start from: the rules in force, or those of all packs put together. An `allow` of a pack is kept to the actions of that pack, so that one pack opens nothing of another. Whatever restricts keeps to its pack too, or leaves out only the actions of the others. Nothing of it is in force before somebody stores it and puts it into force.
- For an action of a tenant the wizard adds one rule. The strictest rule that fits decides, so a deny of the pack or the tenant wins over it.
- The wizard changes a rule in one case only: its own `allow`, when the action became a change, turns into `confirm`. Every other rule for the action stays and is named (`kept`), and so is every rule that is added or changed (`changes`).

**Decision: nobody is told that a human is speaking.** The fixed notice that this is an AI system cannot be removed. A list of words cannot tell an honest text ("Ask for a human agent") from a misleading one ("Live support"), and refusing both teaches people to write around the list. So only a sentence in which the assistant says of itself that it is a human is refused (`says_human`), in English and Arabic, in the wizard, in an overlay and in the settings of the chat. Every other text that speaks of people is pointed out to both people beside the fixed notice.

**Decision: words before data.** Whoever approves first reads, in English or Arabic, what each action does, whose data it uses, what is asked, shown and masked, and every place where somebody went below a proposal. The data itself is below that, whole.

**Consequences.** Only requests that the pack knows are compared, those included for which it knows the topic and would ask which action is meant; a request it does not know can still move, and with a phrase that is named so can other messages with the same words. Single words of alarm that a pack does not know (theft, fire) are such requests: a pack should bring rules for them in each of its languages. The rules of the packs name their own actions, so none that asks for a fresh sign-in (`step_up`) covers a tenant's own action: that one is confirmed, and a tenant that wants more adds a rule. The check for human claims finds the plain first person, not every claim; the rest is up to two people. A tenant's adaptations by hand may still stand before the pack's rules; what they move is named.
