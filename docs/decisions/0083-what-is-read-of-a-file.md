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
| Merged cells | said for each row and column they go over, where the file says how far they go: `colspan` and `rowspan` in HTML, merged cells in Word, Excel and PowerPoint. What they cover is left out and counted. A cell that stands under no whole name is said without one, and counted |
| Rows of names | see the next decision |
| Tables | names hold for one table and never for the next one, behind a gap, a heading or the end of a page |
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

**Decision: names of columns are said only where they are certain. Losing names is acceptable, a wrong name never.** One rule for all formats, in one place (`extract/heads.ts` and `extract/table.ts`):

- *What begins them.* The file marks the row (`th` or `thead`, "Repeat Header Rows" in Word, "Header Row" of a table in PowerPoint, "Format as Table" in Excel, a line of dashes below it in Markdown), or its letters are bold, by themselves or by the style of the table, and those of the row below are not. That a first row reads like names is no reason any more: it is told as it stands, and where the table has figures that is counted. A CSV has no marks: its first row names the columns, because that is what the format has it for, but not where it holds an amount, a value, a name twice or one that begins with a figure other than a year.
  PowerPoint gives every new table a header row, whatever stands in it, so there the words are looked at as well.
- *Tables that Excel knows as such* ("Format as Table") say themselves where they end, whether they have a row of names and whether a row of totals. That is taken as it is said: the names end with the table, a hidden row of names gives none, and a total, which may be a count or an average of its column, is told without names. A sheet whose tables say impossible places is refused.
- *How many rows.* One. Two or three only where the file itself says which cell of the upper row goes over which columns; then the upper name goes before the lower one. Two rows of names without that, and a table that is bold in all rows, have no names.
- *What ends them.* A row in bold letters in the cells of its values, always and whatever it says: "Deposit amount | SAR 10,000 | SAR 50,000" may name the columns below as well as a total may be a total, and nothing in the words tells them apart. So a bold total has no names. A single cell in bold letters below others that are not ends them too; a column that is bold from the first row on does not. Where nothing marks a row, the names end when a column goes on with another kind of value (amount or bare number, percentage, date, words, or a figure with other words around it), or when all values of a row have one form that those of the row above had not. Further: a row whose cells do not stand under the names; an empty cell under a name after a row of one cell, which may be the title of another table, or where two tables may stand side by side; an empty row or column; a heading; in a CSV also a row with another number of fields. The rows below are told without names, and counted. Names begin again only at a row that the file marks, and not there if the row above it may be the upper part of the names.
- *What this costs.* A column that goes from "25" to "Free" or "3%" loses its names from there on.
- *What cannot be seen.* A second row of names without any mark whose values are of the kind and form of those above: "Deposit | 10,000 | 50,000" below "Basic | 15,000 | 25,000". Nobody who looks at the rows alone can see it. Nor can a table be seen to begin that has a title alone in its first cell, no names of its own, and as many columns: its rows read like a group of the table above. A row set apart by the colour of its ground alone, and words under words, are of the first kind. In a table without any mark, the line that is quoted before its rows can in the same way stand over rows of a second table; that is counted.
- *What is no name.* An amount, a percentage, a word such as "Free" or "On request", a text of more than 200 characters.
- Names that no value was told with are said as a row of their own, so that nothing is lost.
- *Rows without names* keep their places: an empty cell is a dash, "Type 0; 300; –; 700". Where the first row has words over nothing but figures, and all rows below are alike, it is quoted before each piece of the table as what may name its columns; else no line is. A table of two columns with words over its figures is counted, because "Fee (USD)" may be the only place that says the currency.

*One switch.* `NAMING.byLooks` in `extract/heads.ts` is on. Off, only what the file marks gives names: none come from bold letters, none in a PDF or a CSV. The tests run both ways.

*In a PDF* there are no tables, only letters and lines. Names are said only when everything that shows them is there: one uninterrupted run of rows of the same columns, or one drawn grid; exactly one bold row at its top; every cell of every row clearly under one name. A line over all columns, a row that is not whole, a cell between two columns, a gap, a second row that may be names, a heading and the end of a page all end the table or its names. A table that goes on over a page has names there only where the page repeats them. A ground of another colour or a rule below the first row is not enough by itself: the reader uses the weight of the letters only. So a PDF whose names are not bold is told without names. In every other case the row is told as it stands, its cells apart, the possible names as a line of their own, and that is counted. An empty cell is a dash only where some row of the table shows a cell in every column; else the cells are told with dots between them, "Sea … 400 … 900", which says that some may be empty and nobody knows which. A label that stands for several rows is drawn beside any of them, often the middle one: where rows beside it have none, the labels are taken out of the rows and told below the table, counted.

*How it is tested.* `names-property.test.ts` invents hundreds of documents for each format, in Latin and in Arabic letters, and reads each figure back. Each figure is there once, and its true names, row, place, section and heading are known. In them are: one or two rows of names, marked, bold or neither; second rows of names further down, of words, amounts, bare numbers, years and "free"; tables below each other with and without a gap, and in PDF and Excel side by side; headings, sections, titles without a mark and sentences between them; merged and empty cells, words among figures, cells of two lines, raised marks, totals; hidden rows, and in Excel hidden columns, formats of numbers and tables Excel knows as such; in PDF page breaks, lines drawn in four ways, and rows whose cells lie over two columns or run into each other. It asserts of the blocks and of the passages made of them that no figure is told under a name, beside a label, in a section or under a heading that is another's, that none is lost and nothing hidden is told, and that a figure without a name is in its own place, also below the line that is quoted before it. A test of its own puts rows of another table right below plain ones. In a PDF, places are not checked for rows told with dots.

It does not hold: second rows of names that cannot be seen (above) are not made; a heading in letters like any other line is known by its text and not by its place; merged cells and pictures of real programs are tested by a few examples only (`names-end.test.ts` and the tests of each format). Two faults put into the code by hand, no look at whether a cell lies over two columns in a PDF, and none at empty cells after a row of one cell, make it fail.

So that the rule is not empty, the same test counts how many figures of plain tables, with one bold or marked row of names, have their names. "Marked only" is the switch above turned off; how many tables have a mark is set by the test, about half in HTML and Word and four of ten in Excel.

| Figures with their names, Latin / Arabic | As it is | Marked only |
|---|---|---|
| HTML | 97 / 97 % | 53 / 53 % |
| Markdown | 99 / 95 % | 99 / 95 % |
| Word | 98 / 98 % | 51 / 51 % |
| Excel | 95 / 95 % | 42 / 42 % |
| PowerPoint | 98 / 98 % | 98 / 98 % |
| PDF | 74 / 69 % | 0 |
| CSV, one table | 67 / 91 % | 0 |

What a CSV loses are tables with a name that begins with a figure ("1 year"). What a PDF loses are mostly tables whose names stand at one side of a column and the figures at the other, and what goes on over a page.

**Decision: a sentence before a list or a table holds for that and not for one of the other kind after it.** "We do not cover:" would else be said of every row. Where the sentence ends with a colon and one line of the other kind follows, it may have been said of both: it is not said there, and that is counted. A list that a paragraph breaks off and the file continues keeps its sentence, and that is counted. This holds for every format.

## Where a reader infers, and what it does

Each place where text is dropped, joined, put in order or put under a name by inference. "Counted" is the count of doubts, unless another is named.

| Place | What it does now |
|---|---|
| **All tables**: which row names the columns | marked by the file: taken. Bold over rows that are not: taken, and counted where a name holds another figure than a year. Else no names, counted where there are figures in more than two columns |
| **All tables**: how far names hold | until a row that is bold, or whose values are of another kind or form, counted; see the decision above |
| **All tables**: empty cells of rows without names | a dash in their place |
| **All tables**: a sentence before a table | said of its rows until a row of one cell without names, which may be the title of another table |
| **All tables**: cells and names that do not match | the same number of cells as names, borders not in line: one under the other. Else the names end, counted |
| **All tables**: one cell over all columns | above the names: a sentence before the table. Below: heads the rows after it, as far as the names hold. A row that only ends after its first cell heads nothing. In a PDF it ends the names |
| **All tables**: a table within a cell | said in one line in that cell, its columns lost. Only texts of a cell, in their order |
| **Lists**: sentence before a list, list broken off | see above |
| **HTML, Markdown**: `sup`, `sub`, `del`, `s`, `strike`, `~~`, `line-through` in the element or in a style sheet of the page | as in the table above |
| **Word**: number of a paragraph | counted from the lists and styles of the file; an unknown form is counted |
| **Word**: note at the foot | see above. In a cell it is part of the cell |
| **Word**: text in boxes | after the paragraph it is fixed to. A picture in front of text is counted |
| **CSV**: what separates the fields | the sign that stands in most of the first lines; a comma within a figure, `1,200`, counts only where there is no other sign |
| **Excel**: which cells are one table | an empty row or column parts tables, unless the rows between are hidden: then they are one. The names above are not said behind a gap, counted. |
| **Excel**: a table the file knows as such | from its first row to its last, as the file says. What stands above, below or beside is not of it |
| **Excel**: a line by itself beside a table | a sentence |
| **Excel**: a cell in the first column that heads those below | only when it is bold or goes over the others |
| **Excel**: what a format hides, adds or shows less of | see above, counted |
| **PowerPoint**: order of boxes | see above, counted where rows and columns are both possible |
| **PowerPoint**: a box under a filled shape or a picture | left out and counted as hidden; under a picture, counted as doubt |
| **PDF**: letters to words | a space where there is room for one. Two figures with a wide gap between them, `1   500`, stay apart and are counted |
| **PDF**: smaller letters above or below a line | a mark or power, kept raised, counted beside a figure |
| **PDF, plain text**: minus sign and sign of a list | `- 50` keeps its sign. In Markdown it is an item, because Markdown says so |
| **PDF**: a gap as the border of a cell | by drawn lines first, else by gaps that rows above and below share |
| **PDF**: a cell over two columns, or between two | it is told as it stands, without a name, and so are the rows below it; counted |
| **PDF**: a row whose first cell is empty | with a figure in it: a row of its own, and the names end, counted, unless drawn lines part each row from the next and only one of the two has figures. A text right below, alone in its row, goes on in the cell above |
| **PDF**: a table that goes on over the page | a table of its own. It has names where the page repeats them. If it has fewer columns than the one before, its cells are told with dots between them |
| **PDF**: which cells of a row are empty | certain where some row has a cell in every column and each cell stands under one of them; else dots, counted |
| **PDF**: a label beside one of several rows | told below the table and not in a row, counted |
| **PDF**: a line above, between or below tables | bold or larger: a heading, and the table ends. Two short texts side by side are never one |
| **PDF**: a figure and a point at the start of a line, `180. Old appliances` | an item where a sentence is over or the list counts on to it; else the rest of the sentence above |
| **PDF**: two columns or a table | long lines or short ones. A line between columns decides |
| **PDF**: head and foot of the pages | see above, counted |
| **PDF**: paragraphs over lines and pages | joined by indent and spacing, only text with text |
| **PDF**: a word cut by a hyphen | joined only where the whole word stands elsewhere in the document; else the hyphen stays |

What is counted is not listed one by one: the console says how many places there are, and with a page, sheet or slide the approver knows where to look.

**Known limits.** Conditional formats of a sheet are not looked at: a colour or a number format they give is not known. In Markdown, text struck through over several lines is read, and counted. Not found: a false outline in an embedded font that has the name of the right letter; text on the master of a slide; Word text under a picture that lies in front (it is counted as doubt); a saved result that Excel would calculate differently; text boxes over the cells of a sheet (counted as not read). Vertical writing in a PDF and fonts that draw their letters by orders of their own are in doubt as a whole.
