# 0053 — How a node stops, and who finishes what it leaves

Date: 2026-12-25. Work package: WP09.

**Order.** On `SIGTERM`, `SIGINT` or the message `shutdown` of a parent process:

1. `/readyz` says no; requests are still served for half a second, because the balancer has not noticed yet;
2. the port is closed and new requests on open connections get 503 with `retryable`; the worker takes no more jobs;
3. turns that run get up to `SHUTDOWN_GRACE_MS` to end and are answered;
4. streams that are still open get an `error` event with `retryable` and end;
5. records that wait are written; the store is closed last.

A second signal changes nothing.

**What is not finished in time** stays in the store with its lease (0039). It is taken up by the same message sent again with the same key, by the next message of the session, or by the worker of another node (`ROLE=all` or `worker`), which also runs the retention jobs. So a client that repeats its message with its key loses nothing, and nothing is done twice. The widget does so by itself.

**Shown by** `tools/tests/postgres-rolling-restart.test.ts`: two server processes on PostgreSQL, 200 customers at once, each node stopped and started in turn, and the shop's own count of cancellations.

**Limits.** A typed "yes" is compared with the time the question was ready (0041), each taken from the clock of the node that did it. Clocks of nodes must agree to well under a second; a yes from a node that is behind is asked again. Buttons carry the id of the question and do not depend on clocks. An outside system that was asked when a node was killed is asked again only as the action gateway allows (0025).

## Changed after the review of WP09

- **The start is written down and has a deadline.** The first line comes before anything is loaded, each stage is logged when it begins, and after `START_TIMEOUT_MS` the process ends with 1, so that whoever runs it starts it again. Before, a start that hung said nothing and stayed.
- **A stop signal during the start** ends the process at once with 0. No request was accepted yet, so no turn is lost.
- **Closing the store** is waited for 15 seconds at most.
- **A database that does not answer**: the server-side limit of a statement does not help when the line is dead. The client now waits two seconds longer than that limit and then gives the connection up. The migrator is the exception.
- **A worker reads a tenant's settings before it takes a turn up.** The time zone was known only to nodes that had served a request of that tenant.
- **A node that is killed** is tested too: 24 turns in the middle of their work on two nodes, one node killed. The other takes them up when their lease has ended. A cancellation that was on its way is not sent again; its customer is told that the outcome is not known (0025).
