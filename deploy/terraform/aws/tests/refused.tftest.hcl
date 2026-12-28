# What the module refuses, before anything is made.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-central-1a", "eu-central-1b", "eu-central-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      address            = "ameen.example.eu-central-1.rds.amazonaws.com"
      master_user_secret = [{ kms_key_id = "", secret_arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:rds!db-1", secret_status = "active" }]
    }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/one" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-central-1:123456789012:log-group:/ameen" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/ameen/1", dns_name = "ameen-1.eu-central-1.elb.amazonaws.com" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/ameen-edge/1" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:listener/app/ameen/1/1" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:eu-central-1:123456789012:task-definition/ameen:1" }
  }
}
mock_provider "helm" {}

variables {
  account      = "123456789012"
  region       = "eu-central-1"
  runs_on      = "serverless"
  schema_image = "ghcr.io/example/ameen@sha256:1111111111111111111111111111111111111111111111111111111111111111"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  serverless = {
    config_directory = "tests/config"
    reader           = "closed"
    hosts            = ["platform.example"]
    certificate_arn  = "arn:aws:acm:eu-central-1:123456789012:certificate/one"
    model_provider   = "own"
  }
}

run "a_tag" {
  command = plan
  variables {
    image = "ghcr.io/example/ameen:1.2.3"
  }
  expect_failures = [var.image]
}

run "a_tag_for_the_jobs" {
  command = plan
  variables {
    schema_image = "ghcr.io/example/ameen:latest"
    image        = ""
  }
  expect_failures = [var.schema_image]
}

run "servers_before_the_schema" {
  command = plan
  variables {
    schema_image = ""
  }
  expect_failures = [var.image]
}

run "no_word_about_the_reader" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "", hosts = ["platform.example"], model_provider = "own" }
  }
  expect_failures = [var.serverless]
}

run "a_model_that_is_none" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "mock" }
  }
  expect_failures = [var.serverless]
}

run "nobody_running" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "own", edge = { min = 0 } }
  }
  expect_failures = [var.serverless]
}

run "no_worker" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "own", workers = 0 }
  }
  expect_failures = [var.serverless]
}

run "a_setting_of_the_module" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "own", environment = { READ_WITHOUT_WALLS = "accept" } }
  }
  expect_failures = [var.serverless]
}

run "a_secret_of_the_module" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "own", more_secrets = ["model-key", "owner-password"] }
  }
  expect_failures = [var.serverless]
}

run "a_reference_without_a_place" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "own", more_secrets = [] }
  }
  expect_failures = [terraform_data.settings]
}

run "a_provider_without_a_route" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["platform.example"], model_provider = "other" }
  }
  expect_failures = [terraform_data.settings]
}

run "a_console_without_a_host" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", reader = "closed", hosts = ["chat.shop.example"], model_provider = "own" }
  }
  expect_failures = [terraform_data.settings]
}

run "nothing_said" {
  command = plan
  variables {
    serverless = null
  }
  expect_failures = [var.serverless]
}

run "somewhere_else" {
  command = plan
  variables {
    runs_on = "vm"
  }
  expect_failures = [var.runs_on]
}

run "a_credential_of_the_collector_without_a_place" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", environment = { TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS" } }
  }
  expect_failures = [terraform_data.settings]
}

run "a_credential_of_the_collector_written_out" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", environment = { TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "api-key=made-up" } }
  }
  expect_failures = [terraform_data.settings]
}

run "a_collector_where_no_way_leads" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", environment = { TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example:4318" } }
  }
  expect_failures = [var.serverless]
}
