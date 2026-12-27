# 0085 — Pictures are read by two readers and confirmed by a person

Date: 2026-12-27. Work package: WP12b, part 2 (pictures and scanned pages).

**Context.** Part 1 reads files that hold text. A scanned page or a photo holds none. Whatever reads letters off a picture errs, and it errs with confidence: a wrong price that is told to a customer is worse than none.

**Decision.** PNG and JPEG pictures, and PDF pages without text, are read by two recognisers that run on the server itself, in WebAssembly. TIFF and WebP are refused by name. It is off until an operator switches on `en`, `ar` or both. Nothing is sent anywhere.

## What is taken

Two recognisers look at every line. The rule, in `pictures/judge.ts`:

- **A figure is taken only** when both read exactly the same, the less certain of the two with 80 or more, and no other figure stands right beside it, because then it may be half of a longer one. A mark right before it is a part of it: a figure with a loose point or sign before it is not taken, and neither is one with ink right before it that no reader gave a name (`pictures/marks.ts`). Without that, `.63` was told as `63`.
- **A word is taken** when the recogniser of its writing has a certainty of 70 or more, and the other one sees no digit there with certainty.
- **Everything else is shown as unread**, with its place and without a guess.
- **Digits of Arabic writing are never taken.** If they are more than a quarter of the figures of a page, no figure of that page is taken.
- With `en` alone, a line with Arabic in it is unread as a whole.

Measured on pages we made ourselves (scan, photo, stamp, turned): 849 figures on English pages, 96.6 % taken and right, 5 taken and wrong, all five under a stamp that covered a digit. That is why a person has to confirm every figure as well. Real pages may do worse.

Measured on real photos, once with the rule as it was, which led to the one about marks, and then once on fresh ones, without changing anything afterwards:

| | Figures taken | Right |
|---|---|---|
| nine photos and scans, before the rule about marks | 118, of 183 on them | 113; of the 5 wrong, 3 had lost the point before them and 2 were cut off by the edge of the paper |
| the same with the rule, counted by the program and not by hand | 123 became 116 | the three are unread now; the two at the edge remain |
| eight fresh receipts | 65 on five of them; three were refused as unclear | 65, compared by eye with the pictures |

65 without a mistake is little: it does not say that there are none. On 36 pages of our own the rule cost 2.8 % of the figures, all on pages with Arabic. `tools/tests/picture-accuracy.test.ts` measures four such pages wherever the model files are present: in print 69 of 69; with a stamp over it 57 right and 3 wrong; with Arabic text 12 of 16, none wrong; with Arabic-Indic digits none taken, as it should be.

## What becomes of it

- **A PDF page is read as a picture** only if it is exactly one picture (JPEG, or plain or packed dots) and nothing else is painted, cut or noted on it. Pages of several pictures, JPEG 2000 and JBIG2 are counted as not read. Text that nobody sees behind a scan is not used: another program made it, and nobody confirmed it.
- **Gaps stay visible.** What is not certain is `[…]` in the text, and the passage says that there is more. A figure is told only beside a word of its own row. Rows are kept, columns are not.
- **Every figure is compared by a person** with its place in the picture, by its number and as it was read. A wrong one becomes a gap in a new version; there is no typing over it, because then a figure would be told that no reader saw. Whoever types gives a text.
- **No version with an open figure is asked for, approved or used.** The control plane refuses it for the maker, for the checker and when it is carried out, and the library once more in the very change: the same picture may be given again in between, and its figures are then open again. For each of these there is a test that fails without the check.
- **The work is done by the job queue**, a page at a time and at most three minutes for one job, so that no lease runs out. A page that was read is never read again for the same file.
- **What the approver sees is made anew**: a PNG of 16 shades and up to 1600 dots a side, from what was read and not from the file of a stranger. The console draws it and needs no permission of its page for it.
- **The original and its pages** are kept in the tenant's store as long as a version needs them and are erased with it and with the tenant. A bundle does not hold them, because it is limited to 2 MiB; the original can be saved on its own, one source at a time: the exit from the platform includes no archive of them. What is kept counts against a limit in bytes for each tenant, 200 MiB unless the operator sets another, with 512 KiB held free for each page still to be read. Of a file that nobody will read any more nothing waits for the hourly sweep. A bundle says what was read from pictures and with what certainty, and one with an open figure is refused.

## Which models, and why no English one

| Used for | Model | Size |
|---|---|---|
| finding lines | PP-OCRv6 small, detection | 9.9 MB |
| Latin writing | PP-OCRv6 small, recognition | 21.2 MB, and its list of signs |
| Arabic and Latin writing | PP-OCRv5 mobile, Arabic recognition | 8.0 MB, and its list of signs |

The first plan had the English PP-OCRv5 model as the second reader of English pages. On pages with Arabic-Indic digits it and PP-OCRv6 make the **same** mistake: neither knows such digits, both see Western ones, and in 52 places they agreed, in 20 of them with 80 or more ("901" with 97). The Arabic model knows those digits. With it as the second reader there were 2 agreements and none with 80 or more, and on English pages the result is as good. So it is the second reader always, also when only `en` is switched on.

The files are **not in this repository**. `npm run models:fetch` fetches the five of them from one fixed state of the publisher, and keeps only what has the size and the SHA-256 that stand in the code. The process that reads checks both again whenever it loads them. If one is missing or is another, no picture is read, the staff are told that nothing is wrong with their picture, and `knowledge.pictures.refused` is on record. The server itself never fetches anything.

## The library

`onnxruntime-web` 1.31.1 (MIT), pinned. It brings `onnxruntime-common` and `platform` (MIT), `long` and `flatbuffers` (Apache-2.0), `guid-typescript` (ISC) and `protobufjs` 7 with its parts (BSD-3-Clause).

- `protobufjs` has an install script, which only compares versions.
- **No install script runs** in this repository any more: `.npmrc` says `ignore-scripts=true`, and a test holds the list of packages that would have one.
- The native `onnxruntime-node` was not taken: the process would need native code, which it is denied.

PNG is decoded by code of our own over `node:zlib`. JPEG is decoded by the decoder that is already in `pdfjs-dist`, after our own check of its marks.

## Where it runs

In a process of its own for every picture, closed as in 0081, and with **another program** than the one for documents. That one takes WebAssembly away from itself and still does. This one keeps it, with an end to its memory. It may open its own code, the kernel (for the digests), the two libraries and the five files; nothing that lies beside them.

| | Limit |
|---|---|
| Time | 90 s; a page takes about 20 s |
| Memory | 1024 MB, three quarters of it for WebAssembly |
| At once | 1 on a node |
| Sides | 10,000 dots, 20 million in all, checked from the header before anything is set aside |
| Unpacked | exactly what the header says, 100 MB at most |
| PNG | not animated, nothing behind its end |
| JPEG | 20 scans at most; any warning of the decoder is a refusal |
| Lines | 400 on a page. A line takes from a fifth of a second to three quarters, by its length and the machine |
| Pages | 20 of one file |

**What it does not close, said as it is.** All that 0081 says of the network, the user of the system and hard limits on memory holds here too, and weighs more: WebAssembly is code, and the runtime is far more of it than a decoder. WP14 has to close the network of this process as well.

- The end of its memory is set where the runtime asks for memory (`new WebAssembly.Memory`), as `onnxruntime-web` does. A module that declares memory of its own would pass it. The only module it loads is the pinned one.
- On Linux the server looks at its memory from outside every 100 ms. On other systems nothing does.
- A JPEG within a PDF is not checked for its number of scans before it is decoded; time and memory end it there.

A page of 20 million dots full of small print was refused for its lines after 7 to 17 seconds, at 672 MB. Without the limit it took over seven minutes for 620 lines, at 676 MB.

## What remains wrong or missing

- Both readers can take the same wrong figure when a stamp or a fold covers a digit.
- A figure that neither of them sees is not marked at all, such as one that a stamp hides whole.
- A figure cut off by the edge of the paper looks whole. The approver is warned, nothing detects it.
- A page with a few foreign signs that look like Arabic-Indic digits can lose all its figures to the rule of the quarter. It happened with one real photo (8 of 28).
- An amount in words ("five hundred"), also in Chinese signs, is a word, not a figure: nobody is asked to confirm it.
- Nothing is made of columns and tables: a figure is told with its line and no more.
- Pages that stand on their side or upside down are refused, not turned, unless the JPEG itself says how it is turned.
