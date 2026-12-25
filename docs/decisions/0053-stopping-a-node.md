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
