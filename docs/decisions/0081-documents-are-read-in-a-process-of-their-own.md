# 0081 — Every document is read in a process of its own

Date: 2026-12-26. Work package: WP12b, part 1.

**Context.** Documents are written by strangers. WP12 read them in the process that answers customers, and four reviews in a row found another document that held it up for seconds (decision [0080](0080-web-addresses-are-off.md)). PDF and Office files bring far more code that reads what others wrote.

**Decision.** `packages/knowledge` says what reading is (`DocumentReader`); the server gives the reader. It starts one process for one document, whatever its format, and ends it after that. What comes back is data nobody trusts: its form, sizes, places and signs are checked, and of a refusal only its name is taken, never its words.

| | Default | What happens |
|---|---|---|
| Time | 30 s | the process is killed: `reading_too_long` |
| Memory | 512 MB, half of it heap | the process ends or is ended: `reading_failed` |
| In | 2 million characters of text, 4 MB of a file | `too_large`, checked by the console, by the API and again by the library |
| Out | what the limits of a source can come to | killed as a flood: `reading_failed` |
| At once | 2 on a node, 1 for a tenant | others wait in turn, tenant by tenant |
| Waiting | 8 for a tenant, 64 in all, 1 minute | `reader_busy`: try again |

The operator sets `knowledge.reading` to `{ "atOnce", "timeoutMs", "memoryMb" }`.

**What the process is given:** the bytes, the format, the limits. No tenant, no name of the file, no setting, no variable of the server's surroundings, no handle but its three pipes.

**What Node 24 keeps from it** (`--permission`, held by a test that tries each): every file but its own code, writing at all, other processes, workers, native code, the inspector. Making code out of text is off as well. Workers stay off although pdf.js would use one: a worker can be started without the restrictions of its process.

**What this does not keep from it, said as it is:**

- **The network.** Node 24 has no right for it that could be left out. We close every door that JavaScript has (`net`, `dgram`, `dns`, `fetch`), which stops a library that would fetch what a document names. It would not stop code that somebody managed to bring in and run.
- It runs as the same user of the system as the server.
- Memory outside of the heap is limited by the process itself, at the places where it asks for it, and on Linux by the server, which looks every 100 ms. On Windows only the first holds.
- If the server is killed outright while a document keeps the process busy, the process ends when it next pauses. A normal stop ends it at once.

**WP14 has to add, in containers:** no network for the reading process, or a reader in a container of its own; a user of its own; a hard limit on its memory (a cgroup); no core dumps, which would hold the document; an init process that takes away what is left.

**Cost.** On the machine of development: a bare Node starts in 80 ms; a small Markdown file is read in 200 ms, a small Word, Excel or PowerPoint file in 230 to 350 ms, a PDF of three pages in 530 ms. All 98 documents of the cost tests of WP12 are read or refused in under 3 s each. The library for PDF is loaded only for a PDF. A process that is kept ready would save about 100 ms and would have to be cleaned between two tenants, so there is none.

**Decision: a slow file does not lose to our own work.** Reading takes longer than before, and in that time the vectors of the text in use may be written. That is no conflict any more. Another file or a withdrawal in that time still is.

**My view on web addresses** (the lead decides). The reason for 0080 is gone: a page can no longer hold up the server, and what remains is the network of the process, which nothing we read would use. I would still leave `knowledge.addresses` off until WP14 closes the network of the reader in the containers we ship, and then switch it on by default there. Until then an operator who switches it on takes a small risk he knows of, and an installation nobody looked after takes none.

**Consequences.** The reader is compiled code: `npm test` compiles first. Tests of the text of a document use a reader within their own process (`createTextReader`), which takes text formats only.
