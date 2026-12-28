data "azurerm_client_config" "this" {}

# Azure has no place without a value: a secret begins with its first one, which the owner writes by the commands of the
# guide. Here is the vault they go into, and the output "secrets" has their names.
resource "azurerm_key_vault" "this" {
  name                          = local.unique
  resource_group_name           = azurerm_resource_group.this.name
  location                      = var.region
  tenant_id                     = data.azurerm_client_config.this.tenant_id
  sku_name                      = "standard"
  rbac_authorization_enabled    = true
  purge_protection_enabled      = true
  soft_delete_retention_days    = 90
  public_network_access_enabled = length(var.key_vault_open_to) > 0

  network_acls {
    default_action = "Deny"
    bypass         = "None"
    ip_rules       = var.key_vault_open_to
  }

  lifecycle {
    # A plan that would destroy it, or put an empty one in its place, is refused as a whole.
    prevent_destroy = !var.accept_removal_of_the_database
  }
}

resource "azurerm_private_endpoint" "vault" {
  count               = local.serverless ? 1 : 0
  name                = "${var.name}-vault"
  resource_group_name = azurerm_resource_group.this.name
  location            = var.region
  subnet_id           = azurerm_subnet.vault[0].id

  private_service_connection {
    name                           = "vault"
    private_connection_resource_id = azurerm_key_vault.this.id
    subresource_names              = ["vault"]
    is_manual_connection           = false
  }

  private_dns_zone_group {
    name                 = "vault"
    private_dns_zone_ids = [azurerm_private_dns_zone.vault[0].id]
  }
}
