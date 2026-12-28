# A network of the platform's own in two zones: subnets of the load balancer, of the tasks, and of the database, which has no way out.
data "aws_availability_zones" "here" {
  state = "available"

  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  zones = local.serverless ? { a = 0, b = 1 } : {}
}

resource "aws_vpc" "own" {
  count                = local.serverless ? 1 : 0
  cidr_block           = "10.90.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = { Name = var.name }
}

resource "aws_subnet" "public" {
  for_each          = local.zones
  vpc_id            = aws_vpc.own[0].id
  availability_zone = data.aws_availability_zones.here.names[each.value]
  cidr_block        = cidrsubnet("10.90.0.0/16", 8, each.value)
  tags              = { Name = "${var.name}-public-${each.key}" }
}

resource "aws_subnet" "tasks" {
  for_each                = local.zones
  vpc_id                  = aws_vpc.own[0].id
  availability_zone       = data.aws_availability_zones.here.names[each.value]
  cidr_block              = cidrsubnet("10.90.0.0/16", 8, each.value + 10)
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.name}-tasks-${each.key}" }
}

resource "aws_subnet" "database" {
  for_each                = local.zones
  vpc_id                  = aws_vpc.own[0].id
  availability_zone       = data.aws_availability_zones.here.names[each.value]
  cidr_block              = cidrsubnet("10.90.0.0/16", 8, each.value + 20)
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.name}-database-${each.key}" }
}

resource "aws_internet_gateway" "own" {
  count  = local.serverless ? 1 : 0
  vpc_id = aws_vpc.own[0].id
}

resource "aws_route_table" "public" {
  count  = local.serverless ? 1 : 0
  vpc_id = aws_vpc.own[0].id
}

resource "aws_route" "public" {
  count                  = local.serverless ? 1 : 0
  route_table_id         = aws_route_table.public[0].id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.own[0].id
}

resource "aws_route_table_association" "public" {
  for_each       = local.zones
  subnet_id      = aws_subnet.public[each.key].id
  route_table_id = aws_route_table.public[0].id
}

# The way out of the tasks, one for each zone: to the registry, the key store, the models and the systems of tenants.
resource "aws_eip" "out" {
  for_each   = local.zones
  domain     = "vpc"
  depends_on = [aws_internet_gateway.own]
}

resource "aws_nat_gateway" "out" {
  for_each      = local.zones
  allocation_id = aws_eip.out[each.key].id
  subnet_id     = aws_subnet.public[each.key].id
}

resource "aws_route_table" "tasks" {
  for_each = local.zones
  vpc_id   = aws_vpc.own[0].id
}

resource "aws_route" "tasks" {
  for_each               = local.zones
  route_table_id         = aws_route_table.tasks[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.out[each.key].id
}

resource "aws_route_table_association" "tasks" {
  for_each       = local.zones
  subnet_id      = aws_subnet.tasks[each.key].id
  route_table_id = aws_route_table.tasks[each.key].id
}
