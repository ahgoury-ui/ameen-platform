# 0097 — Documents are read where there is no network

Date: 2026-12-28. Work package: WP14, part A.

**Context.** Every document is read in a process of its own (decision [0081](0081-documents-are-read-in-a-process-of-their-own.md)), pictures as well ([0085](0085-pictures-are-read-by-two-and-confirmed-by-a-person.md)). Node 24 has no right for the network that could be left out, so code that somebody brought in with a document could still have used it, as the user of the server. For that reason web addresses are off by default ([0080](0080-web-addresses-are-off.md)).

**Decision.** There is a program that only reads: `tools/serve-reader.mjs`, from the same image. It runs in a container or a service of its own, and the server speaks with it over a socket that is a file (`READER_SOCKET`). It starts one process for each document, exactly as a server without it does. The place it runs in has:

| Wall | Compose | systemd |
|---|---|---|
| no network | `network_mode: none` | `PrivateNetwork=yes`, `RestrictAddressFamilies=AF_UNIX` |
| a user of its own | `65533`, the server has `65532` | `ameen-reader`, the server has `ameen` |
| a hard limit on memory, no swap | `mem_limit`, `memswap_limit` | `MemoryMax`, `MemorySwapMax=0` |
| no image of its memory on a disk | `ulimits: core: 0` | `LimitCORE=0` |
| what is left is taken away | an init process; the end of the container ends all in it | `KillMode=control-group` |
| nothing to steal | no secret, no setting, no database | `InaccessiblePaths`, no credential |

**It is tried, not believed.**

- The reader does not start when the system shows a network card beside the loopback, when it has a way to an address nobody has (a datagram socket is connected, nothing is sent), or when it does not say that there is none. It does not start without a limit on memory either.
- It asks again before each document, because a network can be given to a container that runs. Where it finds one it says so, and no document is given to it.
- The server gives a document only to a reader that says that its network is closed. When the reader is not there, or says anything else, the document is not read (`reader_unavailable`). **It is never read on the server's side instead.**
- `npm run test:image` tries from inside the reader's container to reach the server beside it, the host, the internet over both protocols, the address where clouds keep their credentials, and a name. It uses no code of ours that could be what stops it. The same program run where there is a network gets through, so the test would notice if the wall were gone.

**Web addresses are on by default where there is such a reader, and only there.** `knowledge.addresses` that is not set follows `READER_SOCKET`. An operator who writes `false` has none, and one who writes `true` without such a reader has them as before.

**Why a file and not a port.** A socket that is a file works between two places of which one has no network, is guarded by the rights of files, and belongs to one machine. In a cluster two containers of one pod share their network, so there the reader has to be closed in another way: that is decided with the chart (WP14, part B).

**What this does not close, said as it is.**

- The program that listens and the processes that read have the same user. Code that got out of a reading process could disturb the reading of other documents, or say something else than what is in them, until the reader is started again. It could tell nobody. What it says is checked for its form like every answer, and a second person approves every text before it is used.
- The limit on time by the processor (`ulimit -t`) needs `/bin/sh`, which the image does not have. The end of the container does the same: when the program that listens is killed, everything it started ends with it.
- Two servers that share one reader share its places (three at once): the later one waits, and after half a minute is told to come again.
- An installation without such a reader, such as `npm start`, reads as before.
