# The chart in a cluster of the customer, with stand-ins for both providers.
mock_provider "aws" {
  mock_data "aws_subnet" {
    defaults = { cidr_block = "10.4.0.0/24" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-central-1a", "eu-central-1b"] }
  }
  mock_resource "aws_db_instance" {
    defaults = { address = "ameen.example.eu-central-1.rds.amazonaws.com" }
  }
}
mock_provider "helm" {}

variables {
  account = "123456789012"
  region  = "eu-central-1"
  runs_on = "cluster"
  image   = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  cluster = {
    kubeconfig     = "tests/config/values.yaml"
    context        = "demo"
    chart          = "../../helm/ameen"
    values         = "tests/config/values.yaml"
    pack_keys      = "tests/config/pack-keys.json"
    vpc            = "vpc-1"
    subnets        = ["subnet-1", "subnet-2"]
    security_group = "sg-1"
  }
}

run "chart" {
  assert {
    condition     = helm_release.this[0].values[0] == file("tests/config/values.yaml") && helm_release.this[0].values[1] == yamlencode(output.chart_values) && helm_release.this[0].timeout == 600
    error_message = "the values of the operator, then what the module knows"
  }
  assert {
    condition     = output.chart_values.image == { name = "ghcr.io/example/ameen", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" } && output.chart_values.network.database.to[0].ipBlock.cidr == "10.4.0.0/24" && output.chart_values.packKeys == file("tests/config/pack-keys.json")
    error_message = "the image by its digest, and the subnets of the database for the policy of the network"
  }
  assert {
    condition     = aws_db_subnet_group.this.subnet_ids == toset(["subnet-1", "subnet-2"]) && aws_security_group.database.vpc_id == "vpc-1" && [for one in aws_vpc_security_group_ingress_rule.database : "${one.referenced_security_group_id} ${one.from_port}-${one.to_port}"] == ["sg-1 5432-5432"]
    error_message = "the database is in the network of the cluster, and lets in its pods alone"
  }
  assert {
    condition     = aws_db_instance.this.publicly_accessible == false && aws_db_instance.this.deletion_protection && aws_db_instance.this.multi_az && strcontains(output.database_url["ameen_service"], "sslmode=verify-full&sslrootcert=/authority/ca.crt")
    error_message = "the database is as closed as with ECS"
  }
  assert {
    condition     = toset(keys(aws_secretsmanager_secret.this)) == toset(["owner-password", "service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"])
    error_message = "the places are there"
  }
  assert {
    condition     = length(aws_ecs_service.server) + length(aws_ecs_task_definition.job) + length(aws_lb.front) + length(aws_vpc.own) + length(aws_iam_role.this) + length(aws_security_group.front) == 0
    error_message = "nothing of ECS, no way in beside that of the cluster, and no identity with a right"
  }
}

run "places_first" {
  variables {
    image = ""
  }
  assert {
    condition     = length(helm_release.this) == 0 && length(aws_secretsmanager_secret.this) == 5
    error_message = "without an image the chart is not installed"
  }
}
