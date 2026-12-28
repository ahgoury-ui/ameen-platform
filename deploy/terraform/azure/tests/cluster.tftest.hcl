# The chart in a cluster of the customer, with stand-ins for the providers.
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
  runs_on      = "cluster"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  cluster = {
    kubeconfig    = "tests/config/values.yaml"
    context       = "demo"
    chart         = "../../helm/ameen"
    values        = "tests/config/values.yaml"
    pack_keys     = "tests/config/pack-keys.json"
    network       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/cluster"
    subnet        = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/cluster/subnets/database"
    subnet_prefix = "10.4.0.0/28"
  }
}

run "chart" {
  assert {
    condition     = helm_release.this[0].values[0] == file("tests/config/values.yaml") && helm_release.this[0].values[1] == yamlencode(output.chart_values) && helm_release.this[0].timeout == 600
    error_message = "the values of the operator, then what the module knows"
  }
  assert {
    condition     = output.chart_values.image == { name = "ghcr.io/example/ameen", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" } && output.chart_values.network.database.to[0].ipBlock.cidr == "10.4.0.0/28" && output.chart_values.packKeys == file("tests/config/pack-keys.json")
    error_message = "the image by its digest, and the subnet of the database for the policy of the network"
  }
  assert {
    condition     = azurerm_postgresql_flexible_server.this.delegated_subnet_id == var.cluster.subnet && azurerm_private_dns_zone_virtual_network_link.database.virtual_network_id == var.cluster.network
    error_message = "the database is in the network of the cluster, and its name is known there"
  }
  assert {
    condition     = azurerm_postgresql_flexible_server.this.public_network_access_enabled == false && azurerm_postgresql_flexible_server_configuration.this["require_secure_transport"].value == "ON" && length(azurerm_management_lock.database) == 1
    error_message = "the database is as closed as with Container Apps"
  }
  assert {
    condition     = azurerm_key_vault.this.public_network_access_enabled == false && length(output.secrets) == 6
    error_message = "the vault is closed, and waits for the secrets"
  }
  assert {
    condition     = length(azurerm_container_app.server) + length(azurerm_container_app_job.this) + length(azurerm_container_app_environment.this) + length(azurerm_virtual_network.own) + length(azurerm_user_assigned_identity.this) + length(azurerm_role_assignment.reads) == 0
    error_message = "nothing of Container Apps, no way in beside that of the cluster, and no identity with a right"
  }
}

run "places_first" {
  variables {
    image = ""
  }
  assert {
    condition     = length(helm_release.this) == 0
    error_message = "without an image the chart is not installed"
  }
}
