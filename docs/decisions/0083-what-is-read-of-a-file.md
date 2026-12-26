# 0083 — What is read of a file is what a person sees in it

Date: 2026-12-26. Work package: WP12b, part 1.

**Context.** Whoever approves a text looks at the file or at the passages, and customers are told the passages. All three have to be the same. A file can hold text that nobody sees, and can show text that is not in it as text.

**Decision: three counts.** What is surely not seen is left out and counted (`hiddenParts`). What may not be seen, where that cannot be judged, is kept and counted (`unreadStyles`), and the approver compares. What is seen and was not read, a picture, a chart, a formula, a page without text, a field that was filled in, is counted (`pictures`). All three are said to the approver.

**Decision: what counts as unseen in every format.** Letters lower than 4 points; letters in the colour of their ground; what is marked hidden; what lies outside of the page or slide. White letters on a ground that comes from a style or theme are in doubt.

| | Decided |
|---|---|
| Word: deleted and moved text | left out and counted. Inserted text is read, as the page shows it |
| Word: comments | counted |
| Word: notes at the foot | read, right after the paragraph that names them, because they are often its exception |
| Word: head and foot of pages | read once, before the text. The first and the even page only where the file has them different |
| Word: numbers of paragraphs | said where they have words ("Article 5"), left out otherwise |
| Excel: hidden sheets, rows, columns, and formats that show nothing | left out and counted |
| Excel: numbers | as the sheet shows them: rounded, with thousands, percent and currency. A format that cannot be told gives the plain number |
| Excel: dates | year first, `2026-03-04`, whatever the format, because `3/4` is one day here and another there |
| Excel: formulas | the saved result. Nothing is calculated. A file without results is refused with what to do (`not_calculated`) |
| Excel: merged cells | said in each row they go over; a name over several columns goes before the names under it |
| PowerPoint: hidden slides, notes of the speaker, comments | left out and counted |
| PowerPoint: a shape under a filled shape | left out; under a picture, in doubt |
| PDF: text without ink, cut away, on a layer that is off, painted over, under a picture | left out and counted. So is the text a program put behind a scanned page: that page is a picture until OCR reads it (part 2) |
| PDF: a font that says another letter than it draws | in doubt, where the font gives the names of its letters |
| PDF: what stands on every page | said once. Page numbers are left out |
| Macros, files within the file | counted, never opened. Links are text; their targets are not read and never followed |

**Decision: Arabic.** Letters in their drawn forms become the letters they are. In a PDF, which knows only where each letter stands, the order is made from the places: words from the right, numbers and Latin words from the left, brackets so that they close. Letters of Persian that look the same within a word are read as the Arabic ones, unless the document has letters only Persian or Urdu have.

**Decision: a PDF is laid out from the places of its letters:** lines, then columns or tables, then paragraphs. Side by side with long lines are columns, with short ones a table; drawn lines help. A heading is larger or bold and alone. Where that guesses wrong the approver sees it, because he sees the passages and not the file.

**Decision: a sentence before a list does not count for a table after that list.** "We do not cover:" would else be said of every row of it. This holds for HTML and Markdown as well.

**Known limits.** Not found: a false outline in an embedded font that has the name of the right letter; text on the master of a slide; Word text under a picture that lies in front (it is counted as doubt); a saved result that Excel would calculate differently; text boxes over the cells of a sheet (counted as not read). Vertical writing in a PDF and fonts that draw their letters by orders of their own are in doubt as a whole.
