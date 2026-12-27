# Knowledge

A tenant gives the assistant documents to answer from, and answers written by people. It is done in the console under **Knowledge**. Decisions [0073](../decisions/0073-sources-and-their-versions.md) to [0085](../decisions/0085-pictures-are-read-by-two-and-confirmed-by-a-person.md).

## Try it with the demo

```
npm run start:demo
```

Each demo tenant has a few invented documents in English and Arabic.

1. Open `http://localhost:8090/demo-shop` and ask "How long are gift cards valid?". The answer names its source. "Do you wrap gifts?" is an approved answer, given word for word.
2. Ask "When do members see the winter collection?". Nothing is found. Sign in as the customer, who is a member, and ask again.
3. Open `http://demo-shop.localhost:8080/admin`, sign in as `demo-business` and open **Knowledge**. **Add a file** with a sentence of your own: text, or a PDF, Word, Excel or PowerPoint file. **Read the text**, then **Ask to use it in answers**. The assistant does not know it yet.
4. Sign in as `demo-risk`, open **Approvals**, look and approve. Back as `demo-business`, carry it out there. Ask the assistant again.
5. **Withdraw** it. It is gone with the next question.

**Try a question** shows which passages are found and whether the best is sure enough to be told. It also says when the assistant would not look into the documents at all, because a pack places the text at an action or because it is no question.

## What is answered from documents

Only a question about what holds for everybody. A request, a complaint, a report of danger and a question about something of the customer's own are not.

A passage answers only when it holds everything that tells the thing asked about apart. Asked for the platinum card, the assistant does not tell the fee of the classic one: it says that it found no answer. So write documents in the words your customers use, and:

- give each thing its own heading, and say in it what it is about;
- keep what belongs together in one paragraph, one list item or one row. A list item is quoted with the sentence before the list, a row with the names of its columns;
- put a limit into the same paragraph as what it limits, or right after it in one that begins with "This", "Except" or the like. A note directly under a table or list is told with every row. A limit elsewhere is not told; the assistant then only says that the document says more;
- say whom something is for: "the pool for children". Asked for it, the assistant does not tell the hours of the other pool.

The passage is told whole and as what its document says, not as the answer: "This is what the document “Gift cards” says: … If this does not answer your question, a member of staff can help you." A model, where one is used, only chooses which of the found passages that is.

Where customers have other words for something, add them as `synonyms` in the overlay of the pack: `{ "synonyms": [["loyalty points", "stars"]] }`. A second person approves that, because two words that are not the same make wrong answers. A small slip in a longer word is forgiven.

## Sources

| | |
|---|---|
| Files | PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), up to 4 MB; text, Markdown, HTML, JSON, CSV in UTF-8. See below |
| Pages | only where the operator switched them on, see below. One address that begins with `https://` and is open to everybody. A private address needs an entry of the operator under `knowledge.outbound`. No link is followed, and no redirect: give the address it leads to |
| Only for | labels of callers. Empty: everybody |
| Not after | a date from which it is not used |
| Read again | every so many hours, or only when somebody asks. Changed text always waits for a second person |

**Web pages are off by default, unless documents are read where there is no network** ([deploy](deploy.md#the-reader-of-documents)). Without them, save the page and add it as a file. The operator switches them on or off for all tenants, `true` or `false`:

```json
{ "knowledge": { "addresses": true } }
```

A page is read in a process apart from the one that answers customers, like every document, so it cannot hold that one up. Whoever owns the page decides what is in it, though, and nothing of it is used before a person approved it: switch it on where tenants name pages you trust. Switched off again, what came from a page stays in use, is not read again, and its next version is a file.

Nothing is used before a second person approved its text. Withdrawing needs one person and works at once, also for the approved answers that rest on the source.

States: `being_read`, `waits_for_approval`, `in_use`, `failed` (never read), `expired`, `withdrawn`. The list also says when the text was last known to be up to date, how the last reading went and what went wrong. A failed reading leaves the text that is in use.

While a next version waits, the console shows both: the text in use and the one that waits.

When a page changed, its new text waits for a second person like the first one, whatever the change is, and answers stay with the text in use until then. When it is the same, only the date it was last known to be right moves on.

Read the whole text before you approve it, above all of a page of somebody else. The change shows all of it in pages, what is new or changed first. Hidden text is left out where it can be seen to be hidden, and the console says so. It also says when the page has styles that could not be read, as most pages have: then compare the text with the page, because text that a visitor does not see may be among it. Do not add documents about persons: everything here may be told to customers.

## Files

A file is known by its content as well as by its name; where they disagree it is refused. The answer to a customer, the search and the approver are told the **page** of a PDF, the **sheet** of an Excel file and the **slide** of a PowerPoint file. A Word file has no fixed pages, so its headings say where a text stands. Give a file headings, titles of slides and names of sheets that say what they are about.

What a person sees in the file is read, and nothing else. The console says how many parts were left out or not read:

| | |
|---|---|
| Left out and counted as hidden | hidden, deleted, struck-through, tiny and white text, what a merged cell covers, text off the page or painted over; comments, notes of the speaker; hidden slides, sheets, rows and columns; macros and files within the file |
| Counted as places in doubt, and read | what may be hidden, such as white text on a ground that comes from a theme; raised marks beside a figure (`100 ¹`); tables whose columns have no certain names, or lose them on the way; boxes of a slide that could be read in rows or in columns; what stands at the head or foot of all pages. Compare these with the file before you approve, above all the figures |
| Counted as not read | pictures within a document, words on the layout of a slide, charts, formulas, scanned pages (unless the operator has [pictures](#pictures-and-scanned-pages) read), fields that were filled in: give what is written in them as text |

Numbers of an Excel file are written as the sheet shows them, dates always year first (`2026-03-04`). Nothing is calculated: a file whose formulas have no saved results is refused until it was saved in Excel once.

Where it is not certain which name a figure stands under, the figure is told without one: "Annual; 100; 300" in place of "Fee: Annual; Classic: 100; Gold: 300". An empty cell in such a row is a dash. In a PDF, dots between the cells, "Annual … 100", say that some may be empty and it is not known which. A first row that is not marked and not bold is never taken for names, however much it reads like them. So that every figure has its name:

- give each table one row of names, in bold letters, or marked: `th` in a page, "Repeat Header Rows" in Word, "Header Row" in PowerPoint, "Format as Table" in Excel. The first row of a CSV names its columns, so put one table into each file. No row below may be bold: a bold total, too, ends the names;
- keep one kind of value in a column: from a row on where amounts turn into "Free" or percentages, no names are said. Write "0" or give such a row a table of its own;
- put the currency into the cells ("SAR 25") and not only into the name of the column;
- leave no empty row or column in it, and put a heading before the next table;
- give each thing a row of its own, and do not merge cells over rows with figures;
- where a table of a PDF goes on over the page, repeat its names there, and set the names of columns over their figures and not at the other side;
- write an exception into the row it is about, and not as a raised mark with a note below;
- take out what does not hold any more, instead of striking it through.

The text of a PDF is put together from the places of its letters. Look at tables and columns before you approve them. If you have the document it was made from, give that one.

| Refused | What to do |
|---|---|
| `doc`, `xls`, `ppt`, OpenDocument, RTF | save it as `docx`, `xlsx`, `pptx` or PDF |
| files with macros (`docm`, `xlsm`, `pptm`) | save it without them |
| a locked file | save it without a password |
| a damaged one, or one of which a part cannot be read | open it where it was made and save it again |
| a scan or a picture, where the operator does not have pictures read | give the text |
| TIFF, WebP, GIF, HEIC | save it as PNG or JPEG |
| e-mail | it is about persons. Put what customers may be told into a document of its own |

With the API, `POST /knowledge/sources` takes such a file as `data`, in Base64, in place of `content`.

### Pictures and scanned pages

Off until the operator switches it on. Then a PNG, a JPEG and the pages of a PDF that are one picture and nothing else are read, on the server itself. Nothing is sent anywhere.

**Any figure can be wrong, or missing without a mark.** Two readers look at each line. A figure is taken only when both read the same with certainty. Still, both can miss a digit under a stamp or a fold, or one that the edge of the paper cut off, and what is left looks like a whole figure. So a person compares each figure with the picture:

1. **Add a file.** A page takes from ten seconds to a minute and a half. The source is *being read* meanwhile. A page that cannot be read is named, and the others are read all the same.
2. **Compare the figures.** Each one stands beside its place in the picture. Say whether it stands so. A wrong one is taken out of the text and is told to nobody. Nothing says "all are right" for you.
3. Then **Ask to use it in answers**. Until every figure was compared, the server refuses that, the approval and the use, whatever a screen shows.
4. Whoever approves sees the pages with their frames beside the text. Look at the picture first and ask what is **not** in the text.

In the text, `[…]` stands where something was not read with certainty. The same sign is told to customers, and the answer says that there is more in the document. A figure without a word in its row is not told at all. Nothing is made of columns: a figure stands in its row, without the name of its column. The source of an answer says "read from a picture"; for the staff and in the API there is the certainty as well (`certainty`, `pictureCertainty`).

What is not read: digits of Arabic writing (٣٠٠), and all figures of a page on which more than a quarter are such digits or signs that look like them; handwriting; pages that lie on their side; pages with more than 400 lines; pages of a PDF made of several pictures, or of pictures in the forms JPEG 2000 and JBIG2. An amount in words is a word: nobody is asked to confirm it.

Better pictures: scan at 200 to 300 dots an inch, straight and evenly lit, with all edges of the paper on it. Best of all is the document the paper was printed from.

**For the operator.** Get the files that pictures are read with, 39 MB, into a directory the server can read, and name it in the operator settings:

```
npm run models:fetch -- --to /srv/ameen/picture-models
```

```json
{ "knowledge": { "pictures": { "languages": ["en", "ar"], "models": "/srv/ameen/picture-models", "limits": { "timeoutMs": 90000, "memoryMb": 1024 } } } }
```

The command keeps only files with the size and SHA-256 that stand in the code, and the reader checks them again each time. The server itself never fetches any. With `en` alone, a line with Arabic in it is not read. One picture is read at a time on a node; leave room for `memoryMb` beside the server. A file may have up to 20 such pages (`limits.maxScannedPages`). To try it: `npm run start:demo -- --pictures <directory>`. To measure it on our own pages: set `PICTURE_MODELS` to the directory and run `node --conditions=ameen-source --import tsx --test tools/tests/picture-accuracy.test.ts`; without it, `npm test` skips that and says so.

The file and its pages are kept in the tenant's own store as long as a version needs them, and are erased with it and with the tenant. **Save the original** gets the file back. They count towards what a tenant may keep in such files, 200 MiB (`limits.maxTenantFileBytes`), and not towards its characters. A file that waits to be read counts with 512 KiB for each page still to come; one that finds no room is refused, and so is one whose pages turn out to be larger than the room that is left. A file that waits, or could not be read, goes at once when its source is withdrawn or gets another file. A bundle holds the text and that it was compared, not the pictures, and what comes from a bundle counts nothing here: save the originals before you leave.

A rule on a page may have its exception in the next passage, on the next page or on one that could not be read. The assistant then says that the document says more.

### How files are read

Every document, a page and a text as well, is read in a process of its own that ends after it. It has no access to files, to other programs, to settings or keys, and is not told whose document it reads. When a document takes too long, needs too much memory or brings its reader down, only that process ends, and the staff are told. Should the server be killed while it reads, Windows ends the process with it; on Linux the system ends it once it has used the time it may take and 5 seconds more of processor time, for which the server needs `/bin/sh`. Two are read at once on a node and tenants take turns; 4 of one tenant and 16 in all may wait. "The server cannot read documents at this moment" is about the server and not about the document: look for `knowledge.reader.ended` in its log. The operator may change that:

```json
{ "knowledge": { "reading": { "atOnce": 2, "timeoutMs": 30000, "memoryMb": 512 } } }
```

Each document that is read takes up to `memoryMb` beside the server: leave room for `atOnce` of them. What this does not do: Node 24 cannot take the network away from a process. The reader closes it for itself, which holds for everything it is made of. To close it for whatever else might run there, have documents read by a program of its own, as the recipes for [one machine](deploy.md) do. Do not let the system write core dumps of it. Decision [0081](../decisions/0081-documents-are-read-in-a-process-of-their-own.md) says the rest.

## Approved answers

An answer is given word for word, to exactly the questions listed. Another wording is another question, so list the usual ones. It is refused where the pack answers the question by an action, such as "Where is my order?". An answer that rests on a source stops when that source changes or goes; write it again from the new text.

## Who may see what

The labels of a caller come from their sign-in. The issuer names the claim and what its values mean:

```ts
{ issuer: 'https://id.demo-shop.example', subjectKind: 'customer', labelClaim: 'groups', labelMap: { 'gold-tier': 'members' }, … }
```

A source for `members` is found by nobody else, and nobody else can tell that it exists. Whoever may read the configuration in the console sees all sources.

## Meaning, and models

Words find a passage without any model. Vectors of an embedding model can find what is said in other words. They count only when the operator has measured what nearness is worth for that model:

```json
{ "knowledge": { "nearness": { "the-embedding-model": { "none": 0.35, "full": 0.75 } }, "limits": { "maxSources": 200 } } }
```

The name is the one the model is reported with in the usage. Those figures are an example. From `full` on, a passage may answer although a word of the question is not in it, so measure it: take questions with an answer in your documents, and questions beside them (another card, another room, another country), look at the cosine of each with its nearest passage, and set `full` above all that have no answer. When the two cannot be told apart, leave the model out of `nearness`. Embedding goes through the model gateway: residency, redaction and budget hold for it as for every call, and its costs are in the usage. When it is refused, words go on finding. While a tenant is in safe mode or stopped, or held at L0 by its record, a pack or an overlay, nothing goes to an embedding model, neither questions nor documents; pages are still read again, and their vectors are made afterwards.

The offline model knows no meaning. `npm run evals` says what it reaches for each pack.

## Limits

For one tenant 200 sources, 1,000,000 characters in them, 500 approved answers with 300,000 characters and 32 different sets of labels; 2 MB for a page, 4 MB for a file and 300,000 characters for a source; 200 MiB of files that are kept because they were read as pictures; 20 pages that are pictures in a file; 1,000,000 characters of the style sheets in one page, of which more is counted as not read, and 200 columns in a table. The operator may set `limits` to other figures; a bundle that would be too large is refused at the export.

## Leaving

Text in use and approved answers are part of the configuration of a tenant: they are in its bundle, are compared source by source and put into force with it, and are erased with the tenant. Vectors are made again. A page is read again after a restore and until then carries the time of the restore.

## What is recorded

`knowledge.source.added`, `.fetched`, `.refresh_asked`, `.fetch_failed`, `.used`, `.withdrawn`, `.pictures_read`, `.read_failed`, `.figures_compared` with who compared which, `knowledge.pictures.refused` where the files pictures are read with are missing or wrong, `knowledge.answer.used`, `.withdrawn`, and the changes with both people. Entries name sources and versions, never their text or address. A withdrawal keeps the reason as it was written, and it cannot be deleted from the ledger, not even when the tenant or a customer is erased: write no personal data there.
