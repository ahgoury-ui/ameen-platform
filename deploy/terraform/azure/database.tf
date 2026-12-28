# The server cannot be made without a password for its administrator. This one is written to it and kept nowhere:
# not in the state, and not by whoever runs this. The owner sets another one, and that goes into the vault.
ephemeral "random_password" "first" {
  length      = 40
  special     = false
  min_lower   = 1
  min_upper   = 1
  min_numeric = 1
}

resource "azurerm_postgresql_flexible_server" "this" {
  name                          = coalesce(var.database.instance, local.unique)
  resource_group_name           = azurerm_resource_group.this.name
  location                      = var.region
  version                       = "17"
  sku_name                      = var.database.sku
  storage_mb                    = var.database.disk_gb * 1024
  auto_grow_enabled             = true
  public_network_access_enabled = false
  delegated_subnet_id           = local.serverless ? azurerm_subnet.database[0].id : var.cluster.subnet
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  backup_retention_days         = var.database.keep_backups

  administrator_login               = "ameen_admin"
  administrator_password_wo         = ephemeral.random_password.first.result
  administrator_password_wo_version = 1

  authentication {
    password_auth_enabled         = true
    active_directory_auth_enabled = false
  }

  high_availability {
    mode = "ZoneRedundant"
  }

  lifecycle {
    # Azure chooses the zones, and changes places when one fails.
    ignore_changes = [zone, high_availability[0].standby_availability_zone]
    # A plan that would destroy it, or put an empty one in its place, is refused as a whole. The lock below is no help there:
    # it is part of the same plan, which would take it away first. It is for whoever comes by another way.
    prevent_destroy = !var.accept_removal_of_the_database
  }

  depends_on = [azurerm_private_dns_zone_virtual_network_link.database]
}

resource "azurerm_postgresql_flexible_server_configuration" "this" {
  for_each  = { "require_secure_transport" = "ON", "ssl_min_protocol_version" = "TLSv1.2", "azure.extensions" = "VECTOR" }
  server_id = azurerm_postgresql_flexible_server.this.id
  name      = each.key
  value     = each.value
}

resource "azurerm_management_lock" "database" {
  count      = var.accept_removal_of_the_database ? 0 : 1
  name       = "keep"
  scope      = azurerm_postgresql_flexible_server.this.id
  lock_level = "CanNotDelete"
  notes      = "Holds everything that customers and staff wrote. accept_removal_of_the_database takes this away."
}

locals {
  # Azure's authorities are among those that Node knows. Without a password: that comes from the vault, beside it.
  database_url = { for role in ["ameen_admin", "ameen_owner", "ameen_service"] : role =>
    "postgres://${role}@${azurerm_postgresql_flexible_server.this.fqdn}:5432/${role == "ameen_admin" ? "postgres" : "ameen"}?sslmode=verify-full"
  }
}
