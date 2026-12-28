# 0106 — Blue and green

Date: 2026-12-28. Work package: WP14, part B2.

**Context.** A rolling update is what `helm upgrade` does (decision [0104](0104-the-chart.md)). Some operators want the new release beside the old one, look at it, and then send everybody there at once, with a way back that is there at once. Both then run on one database for hours.

**Decision.** Three releases of the one chart, with one file of values.

- **Two colours**, each a full release with its own pods, settings and policies. **The front** is the release whose name is `front.name`, and `front.to: <colour>` says whom it leads to: it renders the Service, whose selector names the pods of that colour, the way in (Ingress or Routes) and the scaling, and nothing else. To switch is to change this one word, and to go back is to change it again. A single release with a selector of its own was not taken: an upgrade of it would run the migration and change its pods together with the traffic.
- **`standby: true` is the colour that waits**, in one word:
  - *It takes no jobs* (`ROLE=edge`, no worker, no caretaker). Two releases may share the jobs, as they do in every rolling update: each job is held by a lease, and one node has it. But a release that nobody has agreed to yet should do nothing on its own. The colour that served keeps them until `standby` is taken from the other. In between both have the role, and the leases decide.
  - *It makes no backup*, or there would be two each night.
  - *It adds to the schema and removes nothing.* The migration runs with `--expand-only`. With a `contract` migration waiting it does nothing at all and says which. A statement of an `expand` file that was let through by `-- accept:` counts as `contract` here, unless it only grants something or makes a policy or a function: the word in the first line is not believed over the statement. The release that serves could live with it only if it is the one directly before, and nothing here knows that. Such a release is brought by a rolling update, after the one before it serves alone.
- **`front.name` is in the values of all three, and not in a command.** With it no colour renders a way in, whatever command is run on it. As a word of one command it would be forgotten at the next ordinary upgrade, and a second Ingress for the same hosts would appear.
- **The front has the scaling, for whoever serves.** With one for each colour, the one that nobody asks goes down to its least number, and a switch or a way back under load would lead everybody to too few pods. Now nobody takes pods from the colour that was left. The price is that they cost something until it is removed.
- **The switch gives the other colour as many pods as serve now**, waits until they are ready, and changes nothing when they do not get ready. A Service that leads nowhere is an outage, and Helm does not notice. The way back is the same block. Beside it stands one command for an emergency, which counts nothing and leads at once to the pods that were kept.
- **`sameRelease: true`** is for the two commands that change something of a colour that runs, and must not bring another release because they were typed in the wrong directory. The chart asks the cluster which image runs, and refuses another; where it cannot ask, it refuses too.
- **Connections that are open stay where they are** until they end; the old colour serves on. It is removed when nobody wants to go back any more.

**What both share.** One database, one ledger, the same secrets, limits and sessions: a customer who began on one colour goes on at the other, and a question that waits is answered there. Also shared is what a release changes when it is only tried: whoever signs in to the waiting colour works on real data.

**Limits.** Back means one release back, as with every update ([store](../guides/store.md#migrations)). A pack comes with its release, so a tenant's overlay that was approved over the new version may not fit the old one after the way back. Twice the pods, twice the connections to the database. A pod disruption budget counts each colour by itself. A tool that renders without asking the cluster cannot use `sameRelease`, and with GitOps nobody counts the pods before a switch.
