# 0103 — The closed reader in a cluster

Date: 2026-12-28. Work package: WP14, part B1.

**Context.** Documents are read where there is no network ([0097](0097-documents-are-read-where-there-is-no-network.md)). On one machine the container or the service manager takes the network away. In a cluster it cannot: all containers of a pod share one network, a socket that is a file does not reach another pod, and a container cannot be started without a network there.

**Decision.** The reader is a second container in the pod of each server, and speaks with it over a socket that is a file, as everywhere else. No port is opened. Its network is closed by the kernel, for its processes alone:

```
setpriv --no-new-privs --seccomp-filter /usr/lib/ameen/no-network.bpf node tools/serve-reader.mjs
```

- **What the filter does.** The kernel asks it at every system call. A socket can be made for `AF_UNIX` and for nothing else, so there is none for the internet, for names, for the cluster's API, for the metadata address, for another pod, or for the server on the loopback both share. Refused as well: `io_uring`, which makes sockets past such a filter; the calls that take a socket or the memory of another process; and the calls of another architecture or numbering, which would be judged by wrong numbers.
- **It cannot be taken off.** It is there before the first line of our code runs, every process that is started inherits it, and no process can remove one. It needs no right: it works with every capability dropped, an arbitrary user, `RuntimeDefault` and no privilege escalation, which is all that `restricted-v2` of OpenShift allows. It is the way systemd carries out `RestrictAddressFamilies=AF_UNIX`, which the recipe for a machine has.
- **What it is made of.** `setpriv` is a part of `util-linux` and comes, with the one library it needs, from the base image that builds ours. The filter is some thirty instructions, written by `tools/lib/socket-filter.mjs` when the image is built, for x86-64 and arm64. A build for anything else fails.
- **The reader still proves it, before each document.** Nothing in 0097 is loosened. A reader that is started in a pod without the filter sees the network card and does not start. One rule is added: where the system does not let it look at the network cards, a socket to its own loopback must be refused as well. A filter that hides the cards and lets connections pass would otherwise be believed where a network plugin answers "no way".
- **Beginning and end.** The reader is a sidecar of Kubernetes (an init container that is always restarted). The chart needs Kubernetes 1.30, which is OpenShift 4.17. It is there before the server and leaves after it, so documents that are read during a stop come to their end.
- **No probe runs in it.** A probe that is a command is a process without the filter, beside a program that opens what strangers wrote. If the reader ends, the cluster starts it again; if it says nothing, the server says `reader_unavailable`.
- **The operator decides, by name.** `reader.mode` has no default and the chart does not render without it: `closed`; `none`, where every document is refused; or `accept-without-walls`, which is `READ_WITHOUT_WALLS=accept` of 0097.

**What was not taken.**

- *A pod of its own behind a NetworkPolicy.* A policy is only kept where the network plugin does it, and the plugin drops what it refuses, which from inside cannot be told from a slow network: the reader could not prove anything, and its rule would have to be loosened. It would need a port, which others in the cluster may reach, and a secret to know the server by, in the one place that must have none.
- *A seccomp profile of the cluster* (`Localhost`) is a file on every node, and `restricted-v2` refuses it.
- *A network namespace of its own*, made from inside, is refused by `RuntimeDefault`.
- *gVisor or Kata* are good further walls where a cluster has them. A chart cannot count on them.

**The NetworkPolicy of the chart is a second wall and not this one.** It belongs to the whole pod, so for the reader it would allow what the server needs.

**What is weaker than on one machine, said as it is.**

| | One machine | Cluster |
|---|---|---|
| no network | there is none in its place | there is one, and the kernel refuses every socket to it. A fault in the kernel's filter, or a way to a socket that nobody thought of, would open it |
| a user of its own | yes | on Kubernetes, yes. OpenShift gives all containers of a pod the same user. They still share neither processes nor files, except the directory of the socket, which the server can only read |
| no swap | set | the reader asks for exactly its limit of memory, for which Kubernetes gives no swap |
| too much memory | the process that took it ends | on most clusters the whole container ends, with what else it was reading, and is started again. Until then its pod gets no requests: one more reason for two pods |
| no image of its memory on a disk | set | cannot be set. The file system is read-only; what a node does with images is the cluster's to say |

- Any process in the pod without the filter could open a socket and pass it to the reader, if somebody controlled both: the containers share the names of sockets that are no files (`abstract`), and the filter lets the reader have those. Ours has none. Such a process comes with `kubectl exec`, a debug container (`kubectl debug`), or a container that something else adds to the pod, as a service mesh does. Give the first two rights to nobody who may not read the secrets of the server either, and leave the pods out of a mesh that adds containers.
- The containers must not see each other's processes (`shareProcessNamespace`): where both have one user, as on OpenShift, the reader could read the memory of the server. The chart does not ask for it, and the lint refuses it.
- Each pod of the server has a reader and its memory.
