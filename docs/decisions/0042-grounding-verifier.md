# 0042 — The grounding check reads forms, and what it cannot see

Date: 2026-12-25. Work package: WP08.

- **Evidence of a turn**: the results of its actions (values, field names, list lengths), passages it cites, what the customer said, and the fixed texts of the pack and the engine. Nothing a model wrote is evidence.
- **Checked in every answer**: numbers and amounts (in digits of any script, with separators, as English or Arabic words, as percentages), dates and times in the usual written forms, links and mail addresses, and names (capitalised words that do not open a sentence and are not ordinary words of the texts). Each must be found in the evidence in a comparable form.
- **By default answers are built from results** by templates and the pack's components (`wording: 'template'`). The built text is checked as well; it fails only if a template or a component is wrong.
- **With `wording: 'model'`** a model words the answer from the results. Its draft is checked by the output guard and the grounding check. If it fails it gets one stricter try, and after that the template answer is sent, the trace says `fallback`, and the rejection is audited (`runtime.answer.rejected`). A draft's tool calls are ignored.
- **What it cannot see.** It reads forms, not meaning. A true figure put next to the wrong label passes ("your limit is 500" when 500 is the balance). So does a claim without a figure, a date or a name in it ("your request was approved"). A number spelled out in another language, a name written without a capital, and scripts without capitals are not recognised as names or numbers. A sentence opener that is not on the list can be taken for a name; that only costs a model draft, which falls back to the template.
- This is why the default is the template, and why the system text tells a model to add nothing. A deployment that turns model wording on should run its sets with its model (WP13).
