# 0072 — What a draft may take over from the pack

Date: 2026-12-26. Work package: WP11.

**Decision: phrases.** What a tenant says customers say comes before most rules of the pack, so "account" would take "close my account" from it.

- A phrase of nothing but common words is refused (`phrase_common`).
- For any other, the plain requests a pack brings in its evaluation set for routing are asked twice, as things are and as they would be. Each that goes elsewhere is named, with where it went and where it goes, to whoever drafts and to whoever approves. It is not refused: replacing an action of the pack by one's own is a fair wish.
- The same is said for a change of an overlay by hand (`moves` in the answer of `POST /overlays/changes`).

**Decision: rules.** A tenant without a rule set of its own runs on those of its packs. The wizard has to write one, and it can hold the rules of one pack only. With several packs it refuses (`rules_of_several_packs`) until a first rule set is in force. For an action of a tenant the wizard adds one rule. The strictest rule that fits decides, so a deny of the pack or the tenant wins over it, and a rule that somebody made stricter is kept and named.

**Decision: nobody is told that a human is speaking.** The fixed notice that this is an AI system cannot be removed. A name or a notice that plainly says the opposite ("Sara, a human advisor") is refused (`says_human`), in English and Arabic, in the wizard, in an overlay and in the settings of the chat. Other wordings are shown to the second person beside the fixed notice.

**Decision: words before data.** Whoever approves first reads, in English or Arabic, what each action does, whose data it uses, what is asked, shown and masked, and every place where somebody went below a proposal. The data itself is below that, whole.

**Consequences.** Only requests that the pack knows are compared; a request it does not know can still move. The rules of the packs name their own actions, so none that asks for a fresh sign-in (`step_up`) covers a tenant's own action: that one is confirmed, and a tenant that wants more adds a rule. The check for human claims finds plain ones, not every one.
