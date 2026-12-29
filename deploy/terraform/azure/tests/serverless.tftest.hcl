# Container Apps, with a stand-in for the provider: nothing is asked of Azure, and nothing here was ever applied there.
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

# A stand-in gives every resource of one kind the same id. Where the tests tell two apart, each has its own.
override_resource {
  target = azurerm_user_assigned_identity.this["server"]
  values = {
    id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.ManagedIdentity/userAssignedIdentities/server"
    principal_id = "00000000-0000-0000-0000-000000000010"
  }
}
override_resource {
  target = azurerm_user_assigned_identity.this["migrate"]
  values = {
    id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.ManagedIdentity/userAssignedIdentities/migrate"
    principal_id = "00000000-0000-0000-0000-000000000011"
  }
}
override_resource {
  target = azurerm_user_assigned_identity.this["roles"]
  values = {
    id           = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.ManagedIdentity/userAssignedIdentities/roles"
    principal_id = "00000000-0000-0000-0000-000000000012"
  }
}
override_resource {
  target = azurerm_subnet.apps[0]
  values = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/ameen/subnets/apps"
  }
}
override_resource {
  target = azurerm_subnet.database[0]
  values = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/ameen/subnets/database"
  }
}
override_resource {
  target = azurerm_subnet.vault[0]
  values = {
    id = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ameen/providers/Microsoft.Network/virtualNetworks/ameen/subnets/vault"
  }
}

variables {
  subscription = "00000000-0000-0000-0000-000000000000"
  region       = "germanywestcentral"
  runs_on      = "serverless"
  schema_image = "ghcr.io/example/ameen@sha256:1111111111111111111111111111111111111111111111111111111111111111"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  serverless = {
    config_directory = "tests/config"
    reader           = "closed"
    hosts            = ["platform.example", "chat.shop.example"]
    model_provider   = "own"
  }
}

run "everything" {
  assert {
    condition     = azurerm_postgresql_flexible_server.this.public_network_access_enabled == false && azurerm_postgresql_flexible_server.this.delegated_subnet_id == azurerm_subnet.database[0].id
    error_message = "the database has a private address alone"
  }
  assert {
    condition     = { for name, one in azurerm_postgresql_flexible_server_configuration.this : name => one.value } == { "require_secure_transport" = "ON", "ssl_min_protocol_version" = "TLSv1.2", "azure.extensions" = "VECTOR" } && alltrue([for url in values(output.database_url) : endswith(url, "?sslmode=verify-full")])
    error_message = "TLS to the database is required, the server is checked, and the extension vector may be made"
  }
  assert {
    condition     = azurerm_management_lock.database[0].lock_level == "CanNotDelete" && azurerm_management_lock.database[0].scope == azurerm_postgresql_flexible_server.this.id
    error_message = "the database is protected from removal"
  }
  assert {
    condition     = azurerm_postgresql_flexible_server.this.backup_retention_days == 14 && azurerm_postgresql_flexible_server.this.high_availability[0].mode == "ZoneRedundant"
    error_message = "copies, a point in time to go back to, and a second zone"
  }
  assert {
    condition     = azurerm_postgresql_flexible_server.this.version == "17"
    error_message = "the version that is tested"
  }
  assert {
    condition     = azurerm_postgresql_flexible_server.this.administrator_password == null && azurerm_postgresql_flexible_server.this.administrator_password_wo == null
    error_message = "the first password of the administrator is in no state"
  }

  assert {
    condition     = azurerm_key_vault.this.public_network_access_enabled == false && azurerm_key_vault.this.network_acls[0].default_action == "Deny" && azurerm_key_vault.this.network_acls[0].bypass == "None" && azurerm_private_endpoint.vault[0].subnet_id == azurerm_subnet.vault[0].id
    error_message = "the vault has a private address alone"
  }
  assert {
    condition     = azurerm_key_vault.this.purge_protection_enabled && azurerm_key_vault.this.rbac_authorization_enabled
    error_message = "what is in the vault cannot be removed for good, and rights are given one by one"
  }
  assert {
    condition     = output.secrets == tolist(["admin-password", "api-key-pepper", "model-key", "owner-password", "service-password", "signing-key", "wrapping-key"])
    error_message = "a place for each secret"
  }
  assert {
    condition = toset([for one in azurerm_role_assignment.reads : "${one.principal_id} ${one.role_definition_name} ${one.scope}"]) == toset([
      for pair in ["server service-password", "server signing-key", "server wrapping-key", "server api-key-pepper", "server model-key", "migrate owner-password", "roles admin-password", "roles owner-password", "roles service-password"] :
      "${azurerm_user_assigned_identity.this[split(" ", pair)[0]].principal_id} Key Vault Secrets User ${azurerm_key_vault.this.id}/secrets/${split(" ", pair)[1]}"
    ])
    error_message = "each identity reads its own secrets and no other"
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : one.identity[0].identity_ids == toset([azurerm_user_assigned_identity.this["server"].id])]) && alltrue([for name, one in azurerm_container_app_job.this : one.identity[0].identity_ids == toset([azurerm_user_assigned_identity.this[name].id])])
    error_message = "everything runs under the identity that is made for it"
  }

  assert {
    condition     = alltrue([for one in azurerm_container_app.server : alltrue([for container in concat(one.template[0].container, one.template[0].init_container) : container.image == var.image])]) && alltrue([for one in azurerm_container_app_job.this : one.template[0].container[0].image == var.schema_image])
    error_message = "the image by its digest, and the jobs from the one that goes ahead"
  }
  assert {
    condition     = toset(keys(azurerm_container_app.server)) == toset(["edge", "worker"]) && length(azurerm_container_app.server["worker"].ingress) == 0 && azurerm_container_app.server["edge"].ingress[0].external_enabled && azurerm_container_app.server["edge"].ingress[0].target_port == 8080
    error_message = "only the one that serves requests has a way in"
  }
  assert {
    condition     = azurerm_container_app.server["edge"].ingress[0].allow_insecure_connections == false
    error_message = "it speaks TLS alone"
  }

  assert {
    condition = alltrue([for role in ["edge", "worker"] : { for env in azurerm_container_app.server[role].template[0].container[0].env : env.name => env.value if try(length(env.secret_name), 0) == 0 } == {
      APP_ENV            = "production"
      DATABASE_URL       = "postgres://ameen_service@ameen.postgres.database.azure.com:5432/ameen?sslmode=verify-full"
      FORWARDED_HOST     = "ignore"
      KEEP_ALIVE_MS      = "245000"
      MODEL_FIRST_START  = "ask"
      MODEL_PROVIDER     = "own"
      MODEL_ROUTES       = "/config/model-routes.json"
      PACKS_TRUSTED_KEYS = "/config/pack-keys.json"
      READER_SOCKET      = "/run/ameen-reader/reader.sock"
      REGION             = "germanywestcentral"
      ROLE               = role
      SETTINGS_PATH      = "/config/settings.json"
      SIGNING_KEY_REF    = "env:SIGNING_KEY"
      WRAPPING_KEY_REF   = "env:WRAPPING_KEY"
      STORE              = "postgres"
      STORE_URL_REF      = "env:DATABASE_URL"
      TRUSTED_PROXIES    = "100.100.0.0/16"
    }])
    error_message = "what a server is told"
  }
  assert {
    condition = alltrue([for one in azurerm_container_app.server : { for env in one.template[0].container[0].env : env.name => env.secret_name if try(length(env.secret_name), 0) > 0 } == { PGPASSWORD = "service-password", SIGNING_KEY = "signing-key", WRAPPING_KEY = "wrapping-key", API_KEY_PEPPER = "api-key-pepper", MODEL_KEY = "model-key" } &&
    { for secret in one.secret : secret.name => secret.key_vault_secret_id if try(length(secret.key_vault_secret_id), 0) > 0 } == { for name in ["service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"] : name => "https://ameen.vault.azure.net/secrets/${name}" }])
    error_message = "secrets come by reference"
  }
  assert {
    condition = alltrue([for one in azurerm_container_app.server : alltrue([for secret in one.secret : try(length(secret.value), 0) == 0]) && alltrue([for volume in one.template[0].volume : volume.storage_type == "EmptyDir"]) && one.template[0].container[0].volume_mounts[0].path == "/config" &&
    [for env in one.template[0].init_container[0].env : [env.name, env.value]] == [["PLACE_INTO", "/config"], ["PLACE_FILES", jsonencode({ for name in ["settings.json", "model-routes.json", "pack-keys.json"] : name => file("tests/config/${name}") })]]])
    error_message = "no secret becomes a file: the operator's files are written by a container that is given none"
  }
  assert {
    condition = { for name, one in azurerm_container_app_job.this : name => { for env in one.template[0].container[0].env : env.name => env.secret_name if try(length(env.secret_name), 0) > 0 } } == {
      migrate = { PGPASSWORD = "owner-password" }
      roles   = { ADMIN_PASSWORD = "admin-password", OWNER_PASSWORD = "owner-password", SERVICE_PASSWORD = "service-password" }
    }
    error_message = "only the jobs have the owner of the tables and the administrator"
  }
  assert {
    condition     = azurerm_container_app_job.this["migrate"].template[0].container[0].args == tolist(["tools/migrate.mjs"]) && azurerm_container_app_job.this["migrate"].replica_retry_limit == 0 && length(azurerm_container_app_job.this["migrate"].manual_trigger_config) == 1
    error_message = "the migration is a job that somebody starts, tried once"
  }

  assert {
    condition = alltrue([for one in azurerm_container_app.server : alltrue([for container in slice(one.template[0].container, 1, 2) :
      container.name == "reader" && container.command == tolist(["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"]) && container.memory == "1.25Gi" &&
    [for env in container.env : env.name] == ["READER_SOCKET", "READER_AT_ONCE"] && [for mount in container.volume_mounts : mount.name] == ["reader"]])])
    error_message = "the reader starts under the filter, with a limit of memory, and is given no secret and no file"
  }

  assert {
    condition     = alltrue([for one in azurerm_container_app.server : one.template[0].container[0].readiness_probe[0].path == "/readyz" && one.template[0].container[0].liveness_probe[0].path == "/livez" && one.template[0].container[0].startup_probe[0].path == "/livez"])
    error_message = "health is asked where the platform answers it"
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : one.template[0].termination_grace_period_seconds == 75])
    error_message = "a server has 75 seconds to stop"
  }
  assert {
    condition     = { for role, one in azurerm_container_app.server : role => [one.template[0].min_replicas, one.template[0].max_replicas] } == { edge = [2, 10], worker = [2, 2] }
    error_message = "two of each, always"
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : one.revision_mode == "Single"])
    error_message = "the old release serves until the new one is ready"
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : sum([for container in one.template[0].container : container.cpu]) == 1.25 && sum([for container in one.template[0].container : tonumber(trimsuffix(container.memory, "Gi"))]) == 2.5])
    error_message = "together the containers are a size that Container Apps has"
  }
  assert {
    condition     = azurerm_container_app_environment.this[0].infrastructure_subnet_id == azurerm_subnet.apps[0].id && azurerm_container_app_environment.this[0].zone_redundancy_enabled
    error_message = "the apps are in the network of the database, in more than one zone"
  }
}

run "places_first" {
  variables {
    image        = ""
    schema_image = ""
  }
  assert {
    condition     = length(azurerm_container_app.server) == 0 && length(azurerm_container_app_job.this) == 0 && length(azurerm_role_assignment.reads) == 0 && startswith(output.address, "ameen-edge.") && output.address_proof != null
    error_message = "without an image there are the vault, the database and the way in, and nothing that runs"
  }
}

run "while_it_is_filled" {
  variables {
    image             = ""
    schema_image      = ""
    key_vault_open_to = ["203.0.113.50"]
  }
  assert {
    condition     = azurerm_key_vault.this.public_network_access_enabled && azurerm_key_vault.this.network_acls[0].default_action == "Deny" && azurerm_key_vault.this.network_acls[0].ip_rules == toset(["203.0.113.50"])
    error_message = "the vault is reached from that one address"
  }
}

run "schema_ahead" {
  variables {
    image = ""
  }
  assert {
    condition     = length(azurerm_container_app_job.this) == 2 && length(azurerm_container_app.server) == 0 && toset(keys(azurerm_role_assignment.reads)) == toset(["migrate owner-password", "roles admin-password", "roles owner-password", "roles service-password"])
    error_message = "the jobs can run before any server does"
  }
}

run "nobody_reads" {
  variables {
    serverless = { config_directory = "tests/config", reader = "none", hosts = ["platform.example"], model_provider = "own" }
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : length(one.template[0].container) == 1 && !contains([for env in one.template[0].container[0].env : env.name], "READ_WITHOUT_WALLS") && contains([for env in one.template[0].container[0].env : env.name], "READER_SOCKET") && one.template[0].container[0].memory == "2Gi"])
    error_message = "none: no reader, and the server is told of a socket where nobody listens"
  }
}

run "accepted_by_name" {
  variables {
    serverless = { config_directory = "tests/config", reader = "accept-without-walls", hosts = ["platform.example"], model_provider = "own", more_secrets = ["model-key", "collector-headers"], environment = { LIMIT_TURN_TIMEOUT_MS = "30000", TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS" }, restarted = "2026-12-28" }
  }
  assert {
    condition     = alltrue([for one in azurerm_container_app.server : { for env in one.template[0].container[0].env : env.name => env.value }["READ_WITHOUT_WALLS"] == "accept" && !contains([for env in one.template[0].container[0].env : env.name], "READER_SOCKET")])
    error_message = "only these words have the server read documents itself"
  }
  assert {
    condition     = { for env in azurerm_container_app.server["worker"].template[0].container[0].env : env.name => env.value }["LIMIT_TURN_TIMEOUT_MS"] == "30000"
    error_message = "limits are passed on"
  }
  assert {
    condition     = { for env in azurerm_container_app.server["worker"].template[0].container[0].env : env.name => env.value }["TELEMETRY_ENDPOINT"] == "https://collector.example"
    error_message = "the collector of telemetry is passed on"
  }
  assert {
    condition     = try({ for env in azurerm_container_app.server["worker"].template[0].container[0].env : env.name => env.secret_name if try(length(env.secret_name), 0) > 0 }["COLLECTOR_HEADERS"], "") == "collector-headers"
    error_message = "its credential comes by reference, from a place of its own"
  }
  assert {
    condition     = { for env in azurerm_container_app.server["edge"].template[0].container[0].env : env.name => env.value }["RESTARTED"] == "2026-12-28"
    error_message = "another word brings a new revision"
  }
}
