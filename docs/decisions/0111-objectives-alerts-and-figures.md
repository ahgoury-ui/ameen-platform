# 0111 — Objectives, alerts, dashboards, and the views of cost and quality

Date: 2026-12-29. Work package: WP15, part B. How to use it: the guides [Observability](../guides/observability.md) and [Control plane and console](../guides/control-plane.md).

**Two places for figures, on purpose.** Alerts and dashboards are the operator's and rest on metrics, which may be lost. What a tenant sees of its cost and quality rests on its own stored records, which are whole, and never on metrics: a collector sees all tenants, a tenant only itself.

**What was looked up on 2026-12-29.** Prometheus 3.17.0 (its OTLP receiver, the default `UnderscoreEscapingWithSuffixes` for names, the form of rules and of `promtool test rules`), the compatibility rules of OpenTelemetry for Prometheus, Grafana 13.4.1 (the classic form of a dashboard, which it still takes).

**Alerts**
- *The rules are Prometheus files*, which the managed services of the three clouds take too. They use the names Prometheus itself gives to what comes over OTLP, so nobody has to write a translation.
- *The names are not trusted.* A table of ours translates the closed list of the kernel (`tools/lib/prometheus-names.mjs`), and every query in rules, dashboards and runbooks is checked against it: metric, label, and value where the list has the values. That the table is right is found out with a real Prometheus, which is sent every metric with every label.
- *Objectives are numbers in one place*, as recorded figures. Alerts take them from there. They fire on the speed at which the errors of a month are used up, over a long and a short time together, so that they come soon and end soon.
- *For each tenant.* One tenant with trouble would vanish in the sum. The price is that small tenants need a least number of turns before an alert can come.
- *Every alert has a runbook, and a day on which it fires and one on which it does not.* Without the second a rule that always fires would pass.
- *No link with an address.* The annotation is a path in the repository, because every operator has its copy elsewhere.
- Runbooks run in a shell with `log` and `nodes`, defined once for each kind of deployment. The test runs every command as it is written, with stand-ins for the programs; that `kubectl`, `docker` and `journalctl` take these options is from their documentation and was not tried against each.

**Cost and quality in the console**
- *Counted by the day.* Reading all calls for each view would grow with the tenant. Each day has one record of sums. New calls are folded into it, with the place up to which they were read in the same write, so that a stop in between or two servers at once count nothing twice.
- *Bounded.* A look reads at most 4 pages of 500 new records, the caretaker 40 in a round. What is not counted yet is said (`complete`). A day has at most 200 lines of model and channel, the rest is `other`. Sums are kept for 400 days.
- *Days begin in the time zone of the budget*, or the bar of today and the budget would speak of different days.
- *The channel* stands in the usage records since this work package. Of older ones it is not known, and that is what is shown.
- *Quality is what happened and what was examined, side by side and not mixed*: how turns ended, answers held back, attacks blocked, and what the signed reports of evaluations found. There is no single mark. Whether customers were content nobody asks them, so nothing says it.
- *Every bar stands beside its number*, and the bar is hidden from screen readers.

**Not done, and left.** Alerts on the machine, the database and single nodes. A rule for costs that jump: budgets hold them, and what is unusual differs for each tenant. Objectives that differ by tenant.
