# 0106 — Blue and green

Date: 2026-12-28. Work package: WP14, part B2.

**Context.** A rolling update is what `helm upgrade` does (decision [0104](0104-the-chart.md)). Some operators want the new release beside the old one, look at it, and then send everybody there at once, with a way back that starts no pod. Both then run on one database for hours.

**Decision.** Three releases of the one chart, with one file of values.

- **Two colours**, each a full release with its own pods, settings and policies. **The front** is a release with `front.to: <colour>`: it renders the Service and the way in (Ingress or Routes), whose selector names the pods of that colour, and nothing else. To switch is to change this one word, and to go back is to change it again. A single release with a selector of its own was not taken: an upgrade of it would run the migration and change its pods together with the traffic.
- **`standby: true` is the colour that waits**, in one word:
  - *It takes no jobs* (`ROLE=edge`, no worker, no caretaker). Two releases may share the jobs, as they do in every rolling update: each job is held by a lease, and one node has it. But a release that nobody has agreed to yet should do nothing on its own. The colour that served keeps them until `standby` is taken from the other. In between both have the role, and the leases decide.
  - *It makes no backup*, or there would be two each night.
  - *It adds to the schema and removes nothing.* The migration runs with `--expand-only`. With a `contract` migration waiting it does nothing at all and says which. The release that serves could live with it only if it is the one directly before, and nothing here knows that. Such a release is brought by a rolling update, after the one before it serves alone.
- **The switch asks first** whether the other colour has at least as many ready pods as the one that serves. A Service that leads nowhere is an outage, and Helm does not notice.
- **Connections that are open stay where they are** until they end; the old colour serves on. It is removed when nobody wants to go back any more.

**What both share.** One database, one ledger, the same secrets, limits and sessions: a customer who began on one colour goes on at the other, and a question that waits is answered there. Also shared is what a release changes when it is only tried: whoever signs in to the waiting colour works on real data.

**Limits.** Back means one release back, as with every update ([store](../guides/store.md#migrations)). A pack comes with its release, so a tenant's overlay that was approved over the new version may not fit the old one after the way back. Twice the pods, twice the connections to the database. A pod disruption budget and the scaling count each colour by itself.
