# 0043 — Guards on input, on results and on output

Date: 2026-12-25. Work package: WP08.

- **Input.** At most 4,000 characters are read. Known attempts to change or reveal the instructions (English and Arabic) are refused with a governed message and an audit record (`runtime.guard.input`). Whole card numbers (checked by their check digit) are removed before the text is routed or kept, and that is audited too.
- **Results.** A result is data. It is never part of the instructions, it cannot choose an action (only the customer's text is given to the classifier and the planner), and a model draft made from it is checked. In addition, a result or a passage that holds text of the form of an instruction or a made-up call marks the turn: **no model is given the results of that turn**, the answer is built by template, and the finding is audited (`runtime.guard.result`).
- **Output.** Held back: confirmation tokens, things of the form of a secret, a run of six or more words of the instructions, and card numbers that are not in the evidence.
- **Limits.** The lists catch known forms. A new phrasing passes the input guard; what then protects is the structure above, the gateway and policy. The lists also catch harmless text now and then ("use the tool tips"); the cost is a refused message or a template answer.
- Ported from the old platform's guardrail: the classes of attack it knew. Its texts were not copied.
