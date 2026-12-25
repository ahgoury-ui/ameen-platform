# 0043 — One way in, and guards on results and on output

Date: 2026-12-25. Work package: WP08. Changed after the review of WP08: everything a customer sends passes one function before anything is recorded.

- **One way in.** `takeIn` in `intake.ts` is called by the engine before the first record of a turn. It takes every typed text, and every string and number inside the value of a `ui_action` (to a depth of 4 and 32 entries at each level; what lies deeper or further is dropped). Each text is:
  - cut to `maxInputChars` (4,000 characters);
  - stripped of characters that are not seen (`\p{Cf}`: zero-width and direction marks), so they hide nothing from the steps that follow;
  - cleaned of whole card numbers (13 to 19 digits of any script, in one run or in groups, checked by their check digit) and of things of the form of a secret (a key, a password, a token), each replaced by `[removed]`;
  - checked for known attempts to change or reveal the instructions (English and Arabic).

  A number is looked at as it would be written; one that the way in would change is replaced by an empty value. A confirmation token that the way in would change is replaced by an empty one, which answers no confirmation.
- **Only the cleaned request goes on.** What is written to the turn's record (`turn.received`), kept with the session, routed, used as a slot value, given to a model or sent to the gateway is the request as the way in left it. Nothing else in the engine sees what the customer sent.
- **What was found is recorded.** The counts of removed card numbers and secrets, and the category of an attempt at the instructions, are part of the turn's record and are audited as `runtime.guard.input` (`card_number`, `secret`, `prompt_injection`). A message with such an attempt is refused with a governed message.
- **The mark names nothing.** `[removed]` deliberately does not say what was removed: a pack's patterns would read the name of the thing as a request about it.
- **Results.** A result is data. It is never part of the instructions, it cannot choose an action (only the customer's text is given to the classifier and the planner), and a model draft made from it is checked. In addition, a result or a passage that holds text of the form of an instruction or a made-up call marks the turn: **no model is given the results of that turn**, the answer is built by template, and the finding is audited (`runtime.guard.result`).
- **Output.** Held back: confirmation tokens, things of the form of a secret, a run of six or more words of the instructions, and card numbers that are not in the evidence.
- **Limits.** The lists catch known forms. A new phrasing of an attempt, a secret of another form, and a card number that fails its check digit pass the way in; what then protects is the structure above, the gateway and policy. The lists also catch harmless text now and then ("use the tool tips", a long number that happens to pass the check); the cost is a refused message, a removed value, or a template answer.
- Ported from the old platform's guardrail: the classes of attack it knew. Its texts were not copied.
