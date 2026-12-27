# 0085 — Pictures are read by two readers and confirmed by a person

Date: 2026-12-27. Work package: WP12b, part 2 (pictures and scanned pages).

**Context.** Part 1 reads files that hold text. A scanned page or a photo holds none. Whatever reads letters off a picture errs, and it errs with confidence: a wrong price that is told to a customer is worse than none.

**Decision.** PNG and JPEG pictures, and PDF pages without text, are read by two recognisers that run on the server itself, in WebAssembly. TIFF and WebP are refused by name. It is off until an operator switches on `en`, `ar` or both. Nothing is sent anywhere. (Built so far: the program that reads PNG and JPEG. PDF pages, the settings and the confirmation follow in this work package.)

## What is taken

Two recognisers look at every line. The rule, in `pictures/judge.ts`:

- **A figure is taken only** when both read exactly the same, the less certain of the two with 80 or more, and no other figure stands right beside it, because then it may be half of a longer one.
- **A word is taken** when the recogniser of its writing has a certainty of 70 or more, and the other one sees no digit there with certainty.
- **Everything else is shown as unread**, with its place and without a guess.
- **Digits of Arabic writing are never taken.** If they are more than a quarter of the figures of a page, no figure of that page is taken.
- With `en` alone, a line with Arabic in it is unread as a whole.

Measured on pages we made ourselves (scan, photo, stamp, turned): 849 figures on English pages, 96.6 % taken and right, 5 taken and wrong, all five under a stamp that covered a digit. That is why a person has to confirm every figure as well. Real pages may do worse.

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
| Lines | 1500 |

**What it does not close, said as it is.** All that 0081 says of the network, the user of the system and hard limits on memory holds here too, and weighs more: WebAssembly is code, and the runtime is far more of it than a decoder. WP14 has to close the network of this process as well.

## What remains wrong or missing

- Both readers can take the same wrong figure when a stamp or a fold covers a digit.
- A figure that neither of them sees is not marked at all.
- An amount in words ("five hundred") is a word, not a figure: nobody is asked to confirm it.
- Nothing is made of columns and tables: a figure is told with its line and no more.
- Pages that stand on their side or upside down are refused, not turned, unless the JPEG itself says how it is turned.
