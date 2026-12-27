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
| Waiting | 4 for a tenant, 16 in all, 1 minute | `reader_busy`: try again |

Whoever waits holds his document in the memory of the server, up to 4 MB as bytes: 64 MB for all who wait, and 8 MB more for the two that are read. (With 64 waiting it would have been 256 MB.) A page that got no turn, or met a server that stops, did nothing wrong: its job is tried again, it is not fetched while there is no room to wait, one that waited in vain waits once more with the text that is already here, and the source says nothing of it.

When the process cannot be started, or says something that is no answer of ours, the staff are told that the server cannot read for the moment and that nothing is wrong with the document (`reader_unavailable`). What the process says is held to the limits of the source whole, before any of it is looked at, and is looked at in pieces of 32,768 characters with a pause for others between them.

The operator sets `knowledge.reading` to `{ "atOnce", "timeoutMs", "memoryMb" }`.

**What the process is given:** the bytes, the format, the limits. No tenant, no name of the file, no setting, no variable of the server's surroundings, no handle but its three pipes.

**What Node 24 keeps from it** (`--permission`, held by a test that tries each): every file but its own code, writing at all, other processes, workers, native code, the inspector. Making code out of text is off as well. Workers stay off although pdf.js would use one: a worker can be started without the restrictions of its process. **WebAssembly** is not among these: measured in Node 24.24 on Linux and on Windows, it can be compiled although making code out of text is off. The reader takes it away from itself before it opens a document, as it does with the network; only what unpacks pictures would use it.

**What this does not keep from it, said as it is:**

- **The network.** Node 24 has no right for it that could be left out. We close every door that JavaScript has (`net`, `dgram`, `dns`, `fetch`), which stops a library that would fetch what a document names. It would not stop code that somebody managed to bring in and run.
- It runs as the same user of the system as the server.
- Memory outside of the heap is limited by the process itself, at the places where it asks for it, and on Linux by the server, which looks every 100 ms. On Windows only the first holds.
- If the server is killed outright (`SIGKILL`, memory of the machine) while a document keeps the process busy, nobody is left to end it. When it next pauses it finds that the server is gone and ends; a document that keeps it in a loop gives it no pause. Windows ends it together with the server. On Linux the system ends it when it has used the time it may take and 5 s more of processor time (`ulimit -t`), so for up to 35 s it goes on beside a server that was started again. For that it is started through `/bin/sh`, which becomes the process and adds none; the script is fixed, and the limit and the command are given to it as arguments. An image without `/bin/sh` starts it directly and has no such limit. On macOS and other systems there is none either. A normal stop ends it at once everywhere.
- Processor time counts all its threads. A document that keeps several busy may be ended a little before its time by the clock; the staff are told the same.

**Tried on Linux** (Node 24.24 in a container, `sh` as dash and as bash): the tests of the reader and of hostile files pass, and a reader in a loop whose server was ended with `SIGKILL` was gone after the time it was given. The tests that hold only there are skipped elsewhere, so CI has to run on Linux.

**Added by [0097](0097-documents-are-read-where-there-is-no-network.md) for the recipes that have it. WP14 had to add, in containers:** no network for the reading process, or a reader in a container of its own; a user of its own; a hard limit on its memory (a cgroup); no core dumps, which would hold the document (`ulimit -c 0` is set for the reader where there is `/bin/sh`, but a system that hands them to a program does not ask for it); `/bin/sh` in the image, or a limit on processor time by other means; an init process that takes away what is left.

**Cost.** On the machine of development: a bare Node starts in 80 ms; a small Markdown file is read in 200 ms, a small Word, Excel or PowerPoint file in 230 to 350 ms, a PDF of three pages in 530 ms. All 98 documents of the cost tests of WP12 are read or refused in under 3 s each. The library for PDF is loaded only for a PDF. A process that is kept ready would save about 100 ms and would have to be cleaned between two tenants, so there is none.

**Decision: a slow file does not lose to our own work.** Reading takes longer than before, and in that time the vectors of the text in use may be written. That is no conflict any more. Another file or a withdrawal in that time still is.

**My view on web addresses** (the lead decides). The reason for 0080 is gone: a page can no longer hold up the server, and what remains is the network of the process, which nothing we read would use. I would still leave `knowledge.addresses` off until WP14 closes the network of the reader in the containers we ship, and then switch it on by default there. Until then an operator who switches it on takes a small risk he knows of, and an installation nobody looked after takes none.

**Consequences.** The reader is compiled code: `npm test` compiles first. Tests of the text of a document use a reader within their own process (`createTextReader`), which takes text formats only.
