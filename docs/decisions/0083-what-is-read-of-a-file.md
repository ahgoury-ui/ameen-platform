# 0083 — What is read of a file is what a person sees in it

Date: 2026-12-26. Work package: WP12b, part 1.

**Context.** Whoever approves a text looks at the file or at the passages, and customers are told the passages. All three have to be the same. A file can hold text that nobody sees, and can show text that is not in it as text.

**The rule, above everything below: a figure is told only with a meaning that is certain.** Where the layout or the format leaves it open, the reader does not guess. It marks the text as doubtful, leaves it out and counts it, or refuses the file and says what to do. A figure that is lost or misplaced without a word is the worst fault this package can have: a customer is told a fee that is not his, and nobody can see why.

**Decision: three counts.** What is surely not seen is left out and counted (`hiddenParts`). What may not be seen, or may belong to something else, where that cannot be judged, is kept and counted (`unreadStyles`; the console calls it places in doubt), and the approver compares. What is seen and was not read, a picture, a chart, a formula, a page without text, a field that was filled in, is counted (`pictures`). All three are said to the approver.

**Decision: what counts as unseen in every format.** Letters lower than 4 points; letters in the colour of their ground; what is marked hidden; what lies outside of the page or slide. White letters on a ground that comes from a style or theme are in doubt.

| | Decided |
|---|---|
| Text that is struck through | left out and counted: it does not hold any more. A word struck through in part is left out whole, because half a figure is another figure. A line drawn over a text by hand, in PDF, is doubt |
| Raised and lowered signs | keep their form and stand apart from a figure: `100 ¹`, `10²`, `m²`. Beside a figure they are counted as doubt, because only a reader can say whether they are a mark or a power |
| Merged cells | said for each row and column they go over. What they cover is left out and counted. A cell that stands under no whole name is said without one, and counted |
| Rows of names | a row the file marks as such, or one that looks and reads like names: no figures but years. The first row of a table that is only taken for it is counted as doubt. Several rows of names go one before the other |
| Tables | a table with a name row of its own begins a new one. Behind a gap the names above are not said, and that is counted |
| Word: deleted and moved text | left out and counted. Inserted text is read, as the page shows it |
| Word: comments | counted |
| Word: notes at the foot | read, right after the paragraph that names them, because they are often its exception. The list goes on behind it. One named in a cell stands in brackets in that cell; one named in the row of names comes after the table |
| Word: head and foot of pages | read once, before the text. The first and the even page only where the file has them different |
| Word: numbers of paragraphs | counted as Word counts them and said where they have words ("Article 5"), left out otherwise. A form of number we do not know is counted as doubt |
| Excel: hidden sheets, rows, columns, and formats that show nothing | left out and counted |
| Excel: numbers | as the sheet shows them: rounded, with thousands, percent and currency. A format that cannot be told gives the plain number and is counted. A number below zero that only its colour shows gets its sign |
| Excel: times | `mm:ss` over an hour and `h:mm` over a day show less than there is: the whole is told, and counted |
| Excel: dates | year first, `2026-03-04`, whatever the format, because `3/4` is one day here and another there |
| Excel: formulas | the saved result. Nothing is calculated. A file without results, or with an empty one where a number belongs, is refused with what to do (`not_calculated`) |
| PowerPoint: order | by where the boxes stand: from above to below, and from the side the writing begins on. Boxes in rows and columns at once, or one whose place no part of the file says, are counted as doubt |
| PowerPoint: words written on a layout or master | counted as not read |
| PowerPoint: hidden slides, notes of the speaker, comments | left out and counted |
| PowerPoint: a shape under a filled shape | left out; under a picture, in doubt |
| PDF: text without ink, cut away, on a layer that is off, painted over, under a picture | left out and counted. So is the text a program put behind a scanned page: that page is a picture until OCR reads it (part 2) |
| PDF: a font that says another letter than it draws | in doubt, where the font gives the names of its letters |
| PDF: what stands on every page | said once, and counted, where the same words stand at the same place. Lines that differ in a figure are never the same. Page numbers are left out only where they count the pages |
| Macros, files within the file | counted, never opened. Links are text; their targets are not read and never followed |

**Decision: Arabic.** Letters in their drawn forms become the letters they are. In a PDF, which knows only where each letter stands, the order is made from the places: words from the right, numbers and Latin words from the left, brackets so that they close. Letters of Persian that look the same within a word are read as the Arabic ones, unless the document has letters only Persian or Urdu have.

**Decision: a PDF is laid out from the places of its letters:** lines, then columns or tables, then paragraphs. Side by side with long lines are columns, with short ones a table; drawn lines decide where there are any. A heading is larger or bold and alone. What a figure belongs to is not guessed: a row that may be one of its own is one, two figures in a cell stay two, and what stays open is counted. The approver sees passages and not the file, so he cannot find a fault he is not told to look for.

**Decision: a sentence before a list or a table holds for that and not for one of the other kind after it.** "We do not cover:" would else be said of every row. Where the sentence ends with a colon and one line of the other kind follows, it may have been said of both: it is not said there, and that is counted. A list that a paragraph breaks off and the file continues keeps its sentence, and that is counted. This holds for every format.

## Where a reader infers, and what it does

Each place where text is dropped, joined, put in order or put under a name by inference. "Counted" is the count of doubts, unless another is named.

| Place | What it does now |
|---|---|
| **All tables**: which row names the columns | marked by the file: taken. Bold, or without figures over figures: taken and counted. Names that hold figures: only years, or a bold one with a figure in it, counted. Else no names |
| **All tables**: cells and names that do not match | the same number of cells as names, borders not in line: one under the other, counted. Else the cell without a name, counted |
| **All tables**: one cell over all columns | above the names: a sentence before the table. Below: heads the rows after it |
| **All tables**: a table within a cell | said in one line in that cell, its columns lost. Only texts of a cell, in their order |
| **Lists**: sentence before a list, list broken off | see above |
| **HTML, Markdown**: `sup`, `sub`, `del`, `s`, `strike`, `~~`, `line-through` in the element or in a style sheet of the page | as in the table above |
| **Word**: number of a paragraph | counted from the lists and styles of the file; an unknown form is counted |
| **Word**: note at the foot | see above. In a cell it is part of the cell |
| **Word**: text in boxes | after the paragraph it is fixed to. A picture in front of text is counted |
| **Excel**: which cells are one table | an empty row or column parts tables, unless the rows between are hidden: then they are one. The names above are not said behind a gap, counted. A row that looks like names begins a table of its own |
| **Excel**: a line by itself beside a table | a sentence |
| **Excel**: a cell in the first column that heads those below | only when it is bold or goes over the others |
| **Excel**: what a format hides, adds or shows less of | see above, counted |
| **PowerPoint**: order of boxes | see above, counted where rows and columns are both possible |
| **PowerPoint**: a box under a filled shape or a picture | left out and counted as hidden; under a picture, counted as doubt |
| **PDF**: letters to words | a space where there is room for one. Two figures with a wide gap between them, `1   500`, stay apart and are counted |
| **PDF**: smaller letters above or below a line | a mark or power, kept raised, counted beside a figure |
| **PDF, plain text**: minus sign and sign of a list | `- 50` keeps its sign. In Markdown it is an item, because Markdown says so |
| **PDF**: a gap as the border of a cell | by drawn lines first, else by gaps that rows above and below share |
| **PDF**: a cell over two columns | by drawn lines, or centred over them; else in the column it stands in, counted |
| **PDF**: a row whose first cell is empty | with a figure in it: a row of its own, counted, unless a drawn box says that it belongs to the one above. A text right below, alone in its row, goes on in the cell above |
| **PDF**: a table that goes on over the page | the names are said again only where columns and lines are the same; counted. Not where the page has names of its own |
| **PDF**: two columns or a table | long lines or short ones. A line between columns decides |
| **PDF**: head and foot of the pages | see above, counted |
| **PDF**: paragraphs over lines and pages | joined by indent and spacing, only text with text |
| **PDF**: a word cut by a hyphen | joined only where the whole word stands elsewhere in the document; else the hyphen stays |

What is counted is not listed one by one: the console says how many places there are, and with a page, sheet or slide the approver knows where to look.

**Known limits.** Conditional formats of a sheet are not looked at: a colour or a number format they give is not known. In Markdown, text struck through over several lines is read, and counted. Not found: a false outline in an embedded font that has the name of the right letter; text on the master of a slide; Word text under a picture that lies in front (it is counted as doubt); a saved result that Excel would calculate differently; text boxes over the cells of a sheet (counted as not read). Vertical writing in a PDF and fonts that draw their letters by orders of their own are in doubt as a whole.
