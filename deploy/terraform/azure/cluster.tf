# Our chart, into a cluster that is there. The chart has its own rules and tests (docs/decisions/0104); what this module knows is said to it.
resource "helm_release" "this" {
  count     = !local.serverless && var.image != "" ? 1 : 0
  name      = var.name
  namespace = var.cluster.namespace
  chart     = var.cluster.chart
  # The migration may take nine minutes.
  timeout = 600
  wait    = true

  values = [
    file(var.cluster.values),
    yamlencode(local.chart_values),
  ]
}

# The database has a name, and may change its address in a subnet that holds nothing else.
locals {
  chart_values = local.serverless ? null : {
    image    = { name = split("@", var.image)[0], digest = try(split("@", var.image)[1], "") }
    packKeys = file(var.cluster.pack_keys)
    network  = { database = { to = [{ ipBlock = { cidr = var.cluster.subnet_prefix } }], port = 5432 } }
  }
}
