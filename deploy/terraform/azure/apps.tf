locals {
  # The kernel gives this program and all it starts no socket for a network (docs/decisions/0103). Where the service does
  # not allow that, the program does not start, and documents are refused.
  reader_command = ["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"]

  apps = !local.serves ? {} : {
    edge   = { min = var.serverless.edge.min, max = var.serverless.edge.max }
    worker = { min = var.serverless.workers, max = var.serverless.workers }
  }
}

resource "azurerm_container_app_environment" "this" {
  count                          = local.serverless ? 1 : 0
  name                           = var.name
  resource_group_name            = azurerm_resource_group.this.name
  location                       = var.region
  infrastructure_subnet_id       = azurerm_subnet.apps[0].id
  internal_load_balancer_enabled = false
  zone_redundancy_enabled        = true
  logs_destination               = var.log_workspace == null ? null : "azure-monitor"

  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }

  lifecycle {
    # Azure names it by itself.
    ignore_changes = [infrastructure_resource_group_name]
  }
}

resource "azurerm_monitor_diagnostic_setting" "logs" {
  count                      = local.serverless && var.log_workspace != null ? 1 : 0
  name                       = "logs"
  target_resource_id         = azurerm_container_app_environment.this[0].id
  log_analytics_workspace_id = var.log_workspace

  enabled_log {
    category_group = "allLogs"
  }
}

# Requests and jobs: only the first has a way in.
resource "azurerm_container_app" "server" {
  for_each                     = local.apps
  name                         = "${var.name}-${each.key}"
  resource_group_name          = azurerm_resource_group.this.name
  container_app_environment_id = azurerm_container_app_environment.this[0].id
  workload_profile_name        = "Consumption"
  # The old one serves until the new one is ready.
  revision_mode = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.this["server"].id]
  }

  # The ingress of Container Apps ends TLS 1.2 and 1.3. Microsoft says nothing of the groups it agrees keys with, and no setting here
  # chooses them: whether X25519MLKEM768 is offered is not promised for this module (docs/guides/edge.md). Ask with tools/check-edge.mjs.
  dynamic "ingress" {
    for_each = each.key == "edge" ? ["edge"] : []
    content {
      external_enabled           = true
      allow_insecure_connections = false
      target_port                = 8080
      transport                  = "http"

      traffic_weight {
        latest_revision = true
        percentage      = 100
      }
    }
  }

  dynamic "secret" {
    for_each = toset(local.server_secrets)
    content {
      name                = secret.key
      key_vault_secret_id = "${azurerm_key_vault.this.vault_uri}secrets/${secret.key}"
      identity            = azurerm_user_assigned_identity.this["server"].id
    }
  }

  template {
    min_replicas                     = each.value.min
    max_replicas                     = each.value.max
    termination_grace_period_seconds = 75

    dynamic "http_scale_rule" {
      for_each = each.key == "edge" ? ["edge"] : []
      content {
        name                = "requests"
        concurrent_requests = "40"
      }
    }

    # Container Apps mounts small files only from among the secrets of the app, and the provider cannot say which: all of
    # them would become files. So this one writes the operator's files, which hold no secret, and ends before the others begin.
    init_container {
      name   = "place"
      image  = var.image
      args   = ["tools/place-files.mjs"]
      cpu    = 0.25
      memory = "0.5Gi"

      env {
        name  = "PLACE_INTO"
        value = "/config"
      }
      env {
        name  = "PLACE_FILES"
        value = jsonencode(local.config)
      }
      volume_mounts {
        name = "config"
        path = "/config"
      }
    }

    container {
      name  = "server"
      image = var.image
      # The sum of all containers must be one of the sizes of the service: a processor to two gigabytes.
      cpu    = local.closed ? 0.75 : 1
      memory = local.closed ? "1.25Gi" : "2Gi"

      dynamic "env" {
        for_each = merge(local.environment, { ROLE = each.key })
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = toset(local.server_secrets)
        content {
          name        = lookup(local.as, env.key, upper(replace(env.key, "-", "_")))
          secret_name = env.key
        }
      }

      startup_probe {
        transport               = "HTTP"
        path                    = "/livez"
        port                    = 8080
        interval_seconds        = 5
        timeout                 = 4
        failure_count_threshold = 30
      }
      liveness_probe {
        transport               = "HTTP"
        path                    = "/livez"
        port                    = 8080
        interval_seconds        = 10
        timeout                 = 5
        failure_count_threshold = 6
      }
      readiness_probe {
        transport               = "HTTP"
        path                    = "/readyz"
        port                    = 8080
        interval_seconds        = 5
        timeout                 = 4
        failure_count_threshold = 2
      }

      volume_mounts {
        name = "config"
        path = "/config"
      }
      dynamic "volume_mounts" {
        for_each = local.closed ? ["reader"] : []
        content {
          name = "reader"
          path = "/run/ameen-reader"
        }
      }
    }

    dynamic "container" {
      for_each = local.closed ? ["reader"] : []
      content {
        name    = "reader"
        image   = var.image
        command = local.reader_command
        args    = ["tools/serve-reader.mjs"]
        cpu     = 0.5
        memory  = "1.25Gi"

        env {
          name  = "READER_SOCKET"
          value = "/run/ameen-reader/reader.sock"
        }
        env {
          name  = "READER_AT_ONCE"
          value = "2"
        }
        volume_mounts {
          name = "reader"
          path = "/run/ameen-reader"
        }
      }
    }

    volume {
      name         = "config"
      storage_type = "EmptyDir"
    }
    dynamic "volume" {
      for_each = local.closed ? ["reader"] : []
      content {
        name         = "reader"
        storage_type = "EmptyDir"
      }
    }
  }

  depends_on = [azurerm_role_assignment.reads, azurerm_private_endpoint.vault, azurerm_private_dns_zone_virtual_network_link.vault, azurerm_postgresql_flexible_server_configuration.this, terraform_data.settings]
}

# Refuses, before anything of the platform runs, what the server would refuse or a customer would find out.
resource "terraform_data" "settings" {
  count = local.serverless ? 1 : 0

  lifecycle {
    precondition {
      condition     = length(local.nowhere) == 0
      error_message = "the files of config_directory or TELEMETRY_HEADERS_REF name secrets that nobody has a place for: ${join(", ", local.nowhere)}. Here a reference is env:NAME, and more_secrets makes the place: model-key is env:MODEL_KEY."
    }
    precondition {
      condition     = contains(keys(try(jsondecode(local.config["model-routes.json"]).providers, {})), var.serverless.model_provider)
      error_message = "model-routes.json has no provider ${var.serverless.model_provider}."
    }
    precondition {
      condition     = contains(var.serverless.hosts, try(jsondecode(local.config["settings.json"]).consoleHost, ""))
      error_message = "hosts must name the consoleHost of settings.json, or nobody of your staff can sign in."
    }
  }
}
