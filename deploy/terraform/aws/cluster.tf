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

# RDS has a name and changes its address behind it, so the pods may reach the subnets it is in. Its security group lets in those of the cluster alone.
data "aws_subnet" "cluster" {
  for_each = local.serverless ? toset([]) : toset(var.cluster.subnets)
  id       = each.key
}

locals {
  chart_values = local.serverless ? null : {
    image    = { name = split("@", var.image)[0], digest = try(split("@", var.image)[1], "") }
    packKeys = file(var.cluster.pack_keys)
    network  = { database = { to = [for one in data.aws_subnet.cluster : { ipBlock = { cidr = one.cidr_block } }], port = 5432 } }
  }
}
