# Three identities. Each may read the secrets named here, one by one, and may do nothing else.
locals {
  reads = !local.serverless ? {} : {
    server  = local.server_secrets
    migrate = ["owner-password"]
    roles   = ["admin-password", "owner-password", "service-password"]
  }
  # A right on a secret can be given only when the secret is there, and it is when somebody says an image.
  given_now = concat(local.serves ? ["server"] : [], local.jobs ? ["migrate", "roles"] : [])
}

resource "azurerm_user_assigned_identity" "this" {
  for_each            = local.reads
  name                = "${var.name}-${each.key}"
  resource_group_name = azurerm_resource_group.this.name
  location            = var.region
}

resource "azurerm_role_assignment" "reads" {
  for_each             = merge([for who, names in local.reads : { for name in names : "${who} ${name}" => { who = who, name = name } if contains(local.given_now, who) }]...)
  scope                = "${azurerm_key_vault.this.id}/secrets/${each.value.name}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.this[each.value.who].principal_id
  principal_type       = "ServicePrincipal"
}
