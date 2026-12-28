# Who may open a connection to whom. What is not here is refused.
resource "aws_security_group" "front" {
  count       = local.serverless ? 1 : 0
  name        = "${var.name}-front"
  description = "The load balancer"
  vpc_id      = aws_vpc.own[0].id
}

resource "aws_security_group" "server" {
  count       = local.serverless ? 1 : 0
  name        = "${var.name}-server"
  description = "The tasks that serve and those that work"
  vpc_id      = aws_vpc.own[0].id
}

resource "aws_security_group" "jobs" {
  count       = local.serverless ? 1 : 0
  name        = "${var.name}-jobs"
  description = "The jobs of the schema"
  vpc_id      = aws_vpc.own[0].id
}

resource "aws_security_group" "database" {
  name        = "${var.name}-database"
  description = "PostgreSQL"
  vpc_id      = local.serverless ? aws_vpc.own[0].id : var.cluster.vpc
}

resource "aws_vpc_security_group_ingress_rule" "customers" {
  count             = local.serverless ? 1 : 0
  security_group_id = aws_security_group.front[0].id
  description       = "Customers and staff"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "front_to_server" {
  count                        = local.serverless ? 1 : 0
  security_group_id            = aws_security_group.front[0].id
  referenced_security_group_id = aws_security_group.server[0].id
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
}

resource "aws_vpc_security_group_ingress_rule" "server_from_front" {
  count                        = local.serverless ? 1 : 0
  security_group_id            = aws_security_group.server[0].id
  referenced_security_group_id = aws_security_group.front[0].id
  ip_protocol                  = "tcp"
  from_port                    = 8080
  to_port                      = 8080
}

# The registry, the key store and the logs; and for a server the models and the systems of tenants.
resource "aws_vpc_security_group_egress_rule" "out" {
  for_each          = local.serverless ? { server = aws_security_group.server[0].id, jobs = aws_security_group.jobs[0].id } : {}
  security_group_id = each.value
  description       = "HTTPS"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "to_database" {
  for_each                     = local.serverless ? { server = aws_security_group.server[0].id, jobs = aws_security_group.jobs[0].id } : {}
  security_group_id            = each.value
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "database" {
  for_each                     = local.serverless ? { server = aws_security_group.server[0].id, jobs = aws_security_group.jobs[0].id } : { cluster = var.cluster.security_group }
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
