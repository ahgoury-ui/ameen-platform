# 0082 — pdf.js for PDF, and our own small readers for packed files and XML

Date: 2026-12-26. Work package: WP12b, part 1.

**Context.** PDF, Word, Excel and PowerPoint have to be read. The owner approved, in principle, a new runtime dependency for this package where it is really needed.

**Decision: `pdfjs-dist` 6.5.438, an exact version, for `packages/knowledge` only.** A PDF has its own fonts, encodings, packings and repairs; writing that anew would be years of faults others have found already.

| | |
|---|---|
| Licence | Apache-2.0 |
| Upkeep | Mozilla; it is the PDF reader of Firefox, with frequent releases |
| Size | 37 MB unpacked. It goes into the image, not into any page |
| Own dependencies | none that are needed. `@napi-rs/canvas`, optional and native, is taken out of the lock file: we draw nothing. `npm install` would put it back; a test of the lock file finds that |
| Install scripts, native build | none |
| Known vulnerabilities | three advisories in OSV, none for this version. The one that let a font run code of the file is closed since 4.2.67, and `eval` is switched off in the process as well |
| Offline | yes. All that fetches is switched off, and the process has no network by any door of JavaScript |

It is loaded only in the reading process (decision [0081](0081-documents-are-read-in-a-process-of-their-own.md)) and only when a PDF is there. It is asked for the drawing orders of a page and for nothing else: no script of the file runs, nothing is drawn, no form is filled. The names of the packings of pictures are made unknown before it sees the file, where they stand in the open, as they do in nearly every file: then none of its picture decoders runs. They are the slowest part and had the most faults, and nobody reads pictures here yet. This is no wall. A file can hide such a name in a packed part or spell it in another way; then the library may unpack that picture, in JavaScript, within the limits of time and memory of the process and without WebAssembly.

It is told to stop at errors. A page it would show with a part missing is refused as damaged, because an approver could not know what is missing.

**Decision: the packing of Office files and their XML are read by about 300 lines of our own** (`src/formats/packed`) over `node:zlib`. The libraries that read `docx` or `xlsx` whole bring many times that, decide for themselves what is hidden, and are lenient where we have to be strict:

- the list at the end of the file is believed only where each part says the same of itself; the end has to be the end; no part lies over another; no two parts have one name, capitals or not; no name leads anywhere. No part is ever written to a disk;
- a part unpacks to the size it says and not a byte more, its checksum is right, and all parts together stay below 96 MB. Only parts that are read are unpacked;
- XML with a `DOCTYPE` is refused, so there are no entities but the five of XML itself. Nesting ends at 200;
- elements count by their namespace and not by the letters before the colon.

**Considered.** A library for the packing alone, such as `yauzl` or `fflate`: good ones, but the checks above would still be ours, and unpacking is in Node. An XML parser: the same.

**Consequences.** Files with the 64-bit form of the packing are refused; Office writes it only above 4 GB. An update of pdf.js is an update of code that reads what strangers write: its advisories have to be followed (`npm run audit:deps` does), and the tests of `packages/knowledge/tests/pdf.test.ts` say whether it still tells the same.
