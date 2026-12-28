# Two jobs that somebody starts, inside the network of the database: who is outside does not reach it.
locals {
  job = !local.jobs ? {} : {
    # Once, before the first migration, and again to change the two passwords.
    roles = {
      program     = "tools/make-roles.mjs"
      environment = { ADMIN_URL_REF = "env:ADMIN_URL", ADMIN_URL = local.database_url["ameen_admin"], ADMIN_PASSWORD_REF = "env:ADMIN_PASSWORD", OWNER_PASSWORD_REF = "env:OWNER_PASSWORD", SERVICE_PASSWORD_REF = "env:SERVICE_PASSWORD" }
      secrets     = { ADMIN_PASSWORD = "admin-password", OWNER_PASSWORD = "owner-password", SERVICE_PASSWORD = "service-password" }
    }
    # Before the servers of each new release. It alone has the owner of the tables.
    migrate = {
      program = "tools/migrate.mjs"
      # Nothing is signed there; the settings cannot be read without a name.
      environment = { STORE = "postgres", STORE_URL_REF = "env:DATABASE_URL", DATABASE_URL = local.database_url["ameen_owner"], SIGNING_KEY_REF = "env:NOT_USED" }
      secrets     = { PGPASSWORD = "owner-password" }
    }
  }
}

resource "azurerm_container_app_job" "this" {
  for_each                     = local.job
  name                         = "${var.name}-${each.key}"
  resource_group_name          = azurerm_resource_group.this.name
  location                     = var.region
  container_app_environment_id = azurerm_container_app_environment.this[0].id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 3600
  # A second try is somebody's decision.
  replica_retry_limit = 0

  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.this[each.key].id]
  }

  dynamic "secret" {
    for_each = each.value.secrets
    content {
      name                = secret.value
      key_vault_secret_id = "${azurerm_key_vault.this.vault_uri}secrets/${secret.value}"
      identity            = azurerm_user_assigned_identity.this[each.key].id
    }
  }

  template {
    container {
      name   = "job"
      image  = var.schema_image
      args   = [each.value.program]
      cpu    = 0.5
      memory = "1Gi"

      dynamic "env" {
        for_each = each.value.environment
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = each.value.secrets
        content {
          name        = env.key
          secret_name = env.value
        }
      }
    }
  }

  depends_on = [azurerm_role_assignment.reads, azurerm_private_endpoint.vault, terraform_data.settings]
}
