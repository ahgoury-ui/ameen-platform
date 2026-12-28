# 0098 — What is in the image

Date: 2026-12-28. Work package: WP14, part A.

**Decision: the image is put together from a list and not cleaned up.** `tools/assemble-image.mjs` copies the compiled code of each package, what it reads while it runs, the packs, the widget, the console, six programs and the libraries those need. The list is `tools/lib/image-parts.mjs`. What nobody named is not there: no source, no test, no builder, no demonstration, and not the development key. The same directory is what `deploy/vm/install.sh` puts onto a machine.

- **Of two libraries only a part.** `onnxruntime-web` has 145 MB, `pdfjs-dist` 37 MB, nearly all of it for browsers. The five files our code opens are named. An update of either has to look at that list; a test loads them from the assembled tree, and `npm run test:image` reads a PDF with them.
- **The packs go along whole**, their tests and the source of their hooks included, because a pack's signature covers every file of it.
- **Bases by digest.** `node:24-trixie-slim` builds, `distroless/nodejs24-debian13:nonroot` runs. The digest counts and the name does not. New digests are taken by a person, with a run of the tests; nothing here does it.
- **Production unless told otherwise.** The image sets `APP_ENV=production`, so a container that is started without its settings names what is missing and ends, and never serves the offline model to anybody.
- **Any user.** It runs as `65532:0`, belongs to root, can be written by nobody, and works as any other user of group 0, which is what OpenShift gives.
- **Health.** The image has no shell and no `curl`. `tools/probe.mjs` asks `/readyz` or `/livez` from inside, for engines that run a command. An orchestrator asks over the network.

**Stopping.** Node is the first process of the container and hears `SIGTERM` itself (decision [0053](0053-stopping-a-node.md)). Compose puts an init process before it, for what a killed reader would leave.

- **One program that is not ours:** `setpriv`, with its library and the filter for the reader in a cluster ([0103](0103-the-closed-reader-in-a-cluster.md)).

**Not here yet:** scanning, a list of parts (SBOM), signing and publishing the image. They belong to the release workflow of part B.
