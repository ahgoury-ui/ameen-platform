# 0105 — How a release is made, and who signs it

Date: 2026-12-28. Work package: WP14, part B2.

**Context.** The image, the chart and the key of a release are there ([0098](0098-what-is-in-the-image.md), [0099](0099-the-key-of-a-release.md), [0104](0104-the-chart.md)). A customer gets them from a registry, and must be able to tell that they come from this repository, from a commit whose tests passed, and were not changed on the way. This repository is public: anybody can open a pull request whose code runs in its workflows.

**Decision.** `.github/workflows/release.yml`. A tag `v1.2.3` on a commit of `main` makes a release. Started by hand it is a rehearsal: the same jobs and programs, with a registry that lives inside a job, a key made for the run, and nothing published.

| Job, each after the one before | What it does | Rights beyond reading the source |
|---|---|---|
| `plan` | version, name of the image; refuses and names everything that is missing | reads the settings of the environment |
| `verify` | the whole of `verify.yml` for this commit, the same file | none |
| `packs` | signs the packs | the environment `release`, with the private key |
| `build` | builds each architecture once, on a machine of its kind | none |
| `join` | one index of both; its digest is the release from here on | none |
| `try`, `scan` | side by side: both images run on their own kind of machine; known weaknesses | none |
| `sbom` | the list of parts of each image | none |
| `sign` | signs image, lists, provenance, chart and the files of the release | `id-token` |
| `publish` | copies what was signed, checks it as a customer does, and only then gives it the name of the version | `packages`, the environment `release` |
| `announce` | the release page with its files | `contents` |

- **Nobody holds two of the rights.** Whoever can sign cannot publish, and the other way round. The three jobs at the end run no package from npm: only programs named by version and checksum, and scripts of the commit that use Node's own modules.
- **The private key of the packs never meets the build of the image.** Until now the build had it as a secret of one step, after code of every library and build tool had run there, on two machines. Now one small job signs the packs of the source, with the compiler and the one library that needs, and hands on signatures, which are public. The build takes them (`PACKS=signed`) and stops when they are not by the key it was told. `PACKS=release` stays for whoever builds an image alone.
- **The public half is a file of this repository**, `deploy/release/pack-keys.json`. A change of the key is a commit that is reviewed, and the tag says which key a release has. `packs` refuses a private key that does not fit it.
- **What is published is what was tried.** Jobs hand on one archive, and its SHA-256 goes another way, as an output of the job. The next job compares it, then the digest of the index. The registry is asked for the same digest at the end. Nothing is built twice.
- **Signed with cosign, without a key of ours.** GitHub states which workflow of which repository runs at which tag; Sigstore gives a certificate for ten minutes for that and writes it into a public log. There is no key to lose, and a customer names whom they trust in words: this file, in this repository, at this tag. A rehearsal has a branch where the release has a tag and is refused by the same command. A rehearsal is not started from a tag, because it could not be told apart.
- **Signatures, lists of parts (CycloneDX) and provenance (SLSA, v1) are attached to the image**, so they go along when it is copied to a customer's registry. One program checks all of it. GitHub's own attestations would need a second program and an access to GitHub, and do not go along. The provenance is written by the workflow about itself: it proves no more than the certificate does, and says it in more detail.
- **The files of the release** (keys of the packs, lists, chart, notes) are held together by `SHA256SUMS`, which is signed.
- **Scan: grype**, for each architecture, with its database of the same day. High or critical, with a corrected version available, stops the release. An exception is an entry in `deploy/release/accepted-weaknesses.json` with a reason and an end at most 90 days away; one past its end stops the release even where nothing is found any more, so that the list stays true. The scan first has to find an old package that is planted into a copy of this very image. What was copied without its record (two packages of Debian, the libraries in the console) now has one in the image, or no scanner would ever see it.
- **The chart carries name and digest of the image**, has the version of the release, and is signed as well. It is checked and taken by digest.
- **Notes are read from the repository**: the merges since the release before, and each migration that came with its phase. A migration that was in the release before and was changed or removed stops the release.
- **Which registry** is the variable `RELEASE_IMAGE`; without it `ghcr.io/<owner>/<repository>`. A version that is there with another digest is never written over.
- **Rules for every workflow** are a test (`tools/lib/workflow-rules.mjs`): rights by an exact list, actions by commit, downloads by checksum, images by digest, no `${{ }}` in a script, secrets only in one step of a job with an environment, no `pull_request_target`, no machines of our own.

**What a rehearsal signs with** is asked when it is started. `key`: a key made in the job. Every command of the guide runs, with the key in place of the identity. `github`: with GitHub's identity, exactly as a release does. That writes the name of this repository, the branch and the digests into Sigstore's public log, where nobody can remove them. It is not a publication of the image, but it is one of the fact, so a person chooses it.

**What protects it, and what does not.** The checks in the workflow stop mistakes. They do not stop somebody who can push to this repository: the workflow of a tag is the one in the tagged commit. Against that stand the settings only the owner can make: the environment `release` with a person who must agree and with tags `v*` alone, and rules for `main` and for tags. `plan` refuses while the environment is missing or open. A stranger with write access and without that agreement could still have a certificate made for a tag of theirs; they get neither the key of the packs nor, where the registry has its own password, the registry. So production has two proofs that fail apart: the signature of the image, and that of the packs, which the server itself asks for at every start.

**Not covered.** The commit is trusted, and so are GitHub, its machines and Sigstore. Whoever takes over a program we pin by checksum before we pin it is inside. The builds are not reproducible bit for bit. Debian's weaknesses without a correction are printed and stop nothing.
