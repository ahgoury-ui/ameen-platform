# 0042 — The grounding check fails closed, and what it still cannot see

Date: 2026-12-25. Work package: WP08. Rewritten after the review of WP08: the check was a list of forms to look for; it is now a whitelist.

- **Evidence of a turn**: the results of its actions (values, field names, and the length of each list under the list's name), passages it cites, what the customer said in this dialogue, the customer's verified name, and the fixed texts of the pack and the engine (titles, prompts, the engine's sentences, governed error messages). Nothing a model wrote is evidence.
- **One reader.** The evidence is collected and the answer is checked with the same reader (`grounding/reader.ts`), so the two never disagree about what a run of characters is. Before reading, compatibility forms and digits of every script are folded, and every hyphen and minus becomes `-`.
- **Every token is classified, and what cannot be classified is ungrounded.** Each of these must be found in the evidence:
  - **Link**: an address of a page or of mail, also without its scheme. The same address, give or take a trailing slash or the scheme.
  - **Date and time**: the usual written forms, English and Arabic month names, times on the clock of twelve or twenty-four hours.
  - **Number**: digits with separators and a decimal point, a sign, a percentage (also as its share: 5% for 0.05), a magnitude (`3M`, `3 million`, `3 ملايين`), an ordinal, and numbers written in English or Arabic words. A negative number must be negative in the evidence. Digits in groups (a telephone number, thousands set apart) are compared as digits.
  - **Count**: the length of a list is grounded only next to a word of the list's name ("Orders: 2", "2 orders").
  - **Identifier**: anything with a digit in it that is no number in a known form (a leading zero, a mask such as `****4321`, letters and digits mixed), and every currency sign and sign of comparison. It must stand in the evidence as written. A masked value gives the evidence no number.
  - **Name**: a word with a capital that does not open a sentence. Only the evidence may give a name.
  - **Word**: in the evidence, in itself or in a plain form of it, or on the closed list of safe wording (`grounding/wording.ts`): function words and common vocabulary that carries no figure, in English and Arabic. Deliberately not on the list: number words, words of quantity or frequency, units of time, money and measure, names of days and months, titles before a name, words that compare. A unit written onto a number, and a word for a day ("Monday", "tomorrow"), must come from the evidence. A word in letters of several scripts must be in the evidence exactly.
- **Hidden characters.** Characters that are not seen (`\p{Cf}`) are taken out of an answer before it is checked, and the checked text is exactly the text that is sent. An answer that still holds one, or a numeral that is no decimal digit, is ungrounded.
- **By default answers are built from results** by templates and the pack's components (`wording: 'template'`). The built text is checked as well, every time. Should it not pass, the customer gets the fixed sentence and the cards, the trace says `fallback`, and the rejection is audited (`runtime.answer.rejected`, reason `built:…`).
- **With `wording: 'model'`** a model words the answer from the results. Its draft is checked by the output guard and the grounding check. If it fails it gets one stricter try, and after that the built text is sent, the trace says `fallback`, and the rejection is audited (`runtime.answer.rejected`). A draft's tool calls are ignored.
- **The closed list will reject honest wordings.** A real model uses words that are neither in the results nor on the list. Such a draft is rejected and the built text is sent, so the cost is a plainer answer and not a wrong one. How often this happens with a real model is not measured yet (WP13).
- **Tests.** `tests/grounding-adversarial.test.ts` holds inventions that must be caught and honest answers that must pass; `tests/grounding-mutation.test.ts` changes one value of an honest answer in many ways and expects each to be caught.

What it still cannot see:

- **A true value under the wrong label passes.** "Your limit is 500" when 500 is the balance; a real date, name or identifier put with the wrong thing. This includes anything the customer wrote, because their message is evidence.
- **A claim that carries no figure, date, name or identifier passes**: a negation, a wrong word for a state that is on the list or in the evidence, "soon", "all".
- `(250.5)` is read as the positive number, not as a debit in the notation of accounts.
- List markers that open lines and run 1, 2, 3 are not checked. A lone `1.` at the start of a line is exempt as well.
- A safe word used as a name where a sentence opens passes.
- A numeric date whose day and month could be swapped grounds both readings.
- `2m` is read as two million, in the evidence and in the answer.

This is why the default is the template, and why the system text tells a model to add nothing. A deployment that turns model wording on should run its sets with its model (WP13).
