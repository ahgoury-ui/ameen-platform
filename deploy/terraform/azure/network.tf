resource "azurerm_resource_group" "this" {
  name     = var.name
  location = var.region
}

# A network of the platform's own, with nothing else in it. A cluster has one already.
resource "azurerm_virtual_network" "own" {
  count               = local.serverless ? 1 : 0
  name                = var.name
  resource_group_name = azurerm_resource_group.this.name
  location            = var.region
  address_space       = ["10.90.0.0/16"]
}

resource "azurerm_subnet" "apps" {
  count                = local.serverless ? 1 : 0
  name                 = "apps"
  resource_group_name  = azurerm_resource_group.this.name
  virtual_network_name = azurerm_virtual_network.own[0].name
  address_prefixes     = ["10.90.0.0/24"]

  delegation {
    name = "apps"
    service_delegation {
      name    = "Microsoft.App/environments"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_subnet" "database" {
  count                = local.serverless ? 1 : 0
  name                 = "database"
  resource_group_name  = azurerm_resource_group.this.name
  virtual_network_name = azurerm_virtual_network.own[0].name
  address_prefixes     = ["10.90.1.0/28"]

  delegation {
    name = "database"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_subnet" "vault" {
  count                = local.serverless ? 1 : 0
  name                 = "vault"
  resource_group_name  = azurerm_resource_group.this.name
  virtual_network_name = azurerm_virtual_network.own[0].name
  address_prefixes     = ["10.90.2.0/28"]
}

# The names of the database and of the vault lead to their private addresses here, and nowhere else.
resource "azurerm_private_dns_zone" "database" {
  # Not the name of a server, which Azure refuses.
  name                = "${var.name}-database.private.postgres.database.azure.com"
  resource_group_name = azurerm_resource_group.this.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "database" {
  name                = "database"
  private_dns_zone_id = azurerm_private_dns_zone.database.id
  virtual_network_id  = local.serverless ? azurerm_virtual_network.own[0].id : var.cluster.network
}

resource "azurerm_private_dns_zone" "vault" {
  count               = local.serverless ? 1 : 0
  name                = "privatelink.vaultcore.azure.net"
  resource_group_name = azurerm_resource_group.this.name
}

resource "azurerm_private_dns_zone_virtual_network_link" "vault" {
  count               = local.serverless ? 1 : 0
  name                = "vault"
  private_dns_zone_id = azurerm_private_dns_zone.vault[0].id
  virtual_network_id  = azurerm_virtual_network.own[0].id
}
