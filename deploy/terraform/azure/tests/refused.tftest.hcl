# What the module refuses, before anything is made.
mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = { tenant_id = "00000000-0000-0000-0000-000000000001" }
  }
  mock_resource "azurerm_resource_group" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen" }
  }
  mock_resource "azurerm_virtual_network" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/ameen" }
  }
  mock_resource "azurerm_subnet" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/ameen/subnets/one" }
  }
  mock_resource "azurerm_private_dns_zone" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/privateDnsZones/one.example" }
  }
  mock_resource "azurerm_postgresql_flexible_server" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.DBforPostgreSQL/flexibleServers/ameen", fqdn = "ameen.postgres.database.azure.com" }
  }
  mock_resource "azurerm_key_vault" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.KeyVault/vaults/ameen", vault_uri = "https://ameen.vault.azure.net/" }
  }
  mock_resource "azurerm_container_app_environment" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.App/managedEnvironments/ameen", default_domain = "demo.germanywestcentral.azurecontainerapps.io", static_ip_address = "203.0.113.9" }
  }
  mock_resource "azurerm_user_assigned_identity" {
    defaults = { id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.ManagedIdentity/userAssignedIdentities/one", principal_id = "00000000-0000-0000-0000-000000000009" }
  }
}
mock_provider "random" {}
mock_provider "helm" {}

variables {
  subscription = "00000000-0000-0000-0000-000000000000"
  region       = "germanywestcentral"
  runs_on      = "serverless"
  schema_image = "ghcr.io/example/ameen@sha256:1111111111111111111111111111111111111111111111111111111111111111"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  serverless = {
    config_directory = "tests/config"
    reader           = "closed"
    hosts            = ["platform.example"]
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
    serverless = { config_directory = "tests/config", reader = "", hosts = ["platform.example"], model_provider = "own" }
  }
  expect_failures = [var.serverless]
}

run "a_model_that_is_none" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "mock" }
  }
  expect_failures = [var.serverless]
}

run "nobody_running" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", edge = { min = 0 } }
  }
  expect_failures = [var.serverless]
}

run "no_worker" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", workers = 0 }
  }
  expect_failures = [var.serverless]
}

run "a_setting_of_the_module" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", environment = { READ_WITHOUT_WALLS = "accept" } }
  }
  expect_failures = [var.serverless]
}

run "a_secret_of_the_module" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", more_secrets = ["model-key", "owner-password"] }
  }
  expect_failures = [var.serverless]
}

run "everybody_a_proxy" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", trusted_proxies = ["0.0.0.0/0"] }
  }
  expect_failures = [var.serverless]
}

run "a_reference_without_a_place" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", more_secrets = [] }
  }
  expect_failures = [terraform_data.settings]
}

run "a_provider_without_a_route" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "other" }
  }
  expect_failures = [terraform_data.settings]
}

run "a_console_without_a_host" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["chat.shop.example"], model_provider = "own" }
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

run "a_range_that_opens_the_vault" {
  command = plan
  variables {
    key_vault_open_to = ["0.0.0.0/0"]
  }
  expect_failures = [var.key_vault_open_to]
}

run "a_credential_of_the_collector_without_a_place" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", environment = { TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS" } }
  }
  expect_failures = [terraform_data.settings]
}

run "a_credential_of_the_collector_written_out" {
  command = plan
  variables {
    serverless = { config_directory = "tests/config", reader = "closed", hosts = ["platform.example"], model_provider = "own", environment = { TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "api-key=made-up" } }
  }
  expect_failures = [terraform_data.settings]
}
