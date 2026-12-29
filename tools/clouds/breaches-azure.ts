import type { Breach, Breaches } from './breaches.js';

const breach = (noticed: string, file: string, from: string, to: string, every = false): Breach => [noticed, { file, from, to, every }];

const serverless: readonly Breach[] = [
  breach('the database has a private address alone', 'database.tf', 'public_network_access_enabled = false', 'public_network_access_enabled = true'),
  breach('TLS to the database is required, the server is checked, and the extension vector may be made', 'database.tf', '"require_secure_transport" = "ON"', '"require_secure_transport" = "OFF"'),
  breach('the database is protected from removal', 'database.tf', '"CanNotDelete"', '"ReadOnly"'),
  breach('copies, a point in time to go back to, and a second zone', 'database.tf', '"ZoneRedundant"', '"SameZone"'),
  breach('the version that is tested', 'database.tf', '"17"', '"14"'),
  breach('the first password of the administrator is in no state', 'database.tf', 'administrator_password_wo         = ephemeral.random_password.first.result\n  administrator_password_wo_version = 1', 'administrator_password            = "planted-password-1"'),
  breach('the vault has a private address alone', 'secrets.tf', 'default_action = "Deny"', 'default_action = "Allow"'),
  breach('what is in the vault cannot be removed for good, and rights are given one by one', 'secrets.tf', 'purge_protection_enabled      = true', 'purge_protection_enabled      = false'),
  breach('a place for each secret', 'settings.tf', 'concat(["admin-password", "owner-password"], local.server_secrets)', 'concat(["admin-password", "owner-password", "one-more"], local.server_secrets)'),
  breach('each identity reads its own secrets and no other', 'identities.tf', '/secrets/${each.value.name}"', '"'),
  breach('everything runs under the identity that is made for it', 'jobs.tf', 'azurerm_user_assigned_identity.this[each.key].id', 'azurerm_user_assigned_identity.this["server"].id', true),
  breach('the image by its digest, and the jobs from the one that goes ahead', 'jobs.tf', 'image  = var.schema_image', 'image  = "ghcr.io/example/ameen:latest"'),
  breach('only the one that serves requests has a way in', 'apps.tf', 'dynamic "ingress" {\n    for_each = each.key == "edge" ? ["edge"] : []', 'dynamic "ingress" {\n    for_each = ["edge"]'),
  breach('it speaks TLS alone', 'apps.tf', 'allow_insecure_connections = false', 'allow_insecure_connections = true'),
  breach('what a server is told', 'settings.tf', 'APP_ENV            = "production"', 'APP_ENV            = "development"'),
  breach('secrets come by reference', 'settings.tf', '"service-password" = "PGPASSWORD" }', '"service-password" = "PASSWORD" }'),
  breach("no secret becomes a file: the operator's files are written by a container that is given none", 'apps.tf', '      name         = "config"\n      storage_type = "EmptyDir"', '      name         = "config"\n      storage_type = "Secret"'),
  breach('only the jobs have the owner of the tables and the administrator', 'jobs.tf', '{ PGPASSWORD = "owner-password" }', '{ PGPASSWORD = "admin-password" }'),
  breach('the migration is a job that somebody starts, tried once', 'jobs.tf', 'replica_retry_limit = 0', 'replica_retry_limit = 3'),
  breach('the reader starts under the filter, with a limit of memory, and is given no secret and no file', 'apps.tf', '"--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", ', '"--no-new-privs", '),
  breach('health is asked where the platform answers it', 'apps.tf', '"/readyz"', '"/livez"'),
  breach('a server has 75 seconds to stop', 'apps.tf', 'termination_grace_period_seconds = 75', 'termination_grace_period_seconds = 30'),
  breach('two of each, always', 'apps.tf', 'min = var.serverless.edge.min', 'min = 0'),
  breach('the old release serves until the new one is ready', 'apps.tf', 'revision_mode = "Single"', 'revision_mode = "Multiple"'),
  breach('together the containers are a size that Container Apps has', 'apps.tf', '? 0.75 : 1', '? 1 : 1'),
  breach('the apps are in the network of the database, in more than one zone', 'apps.tf', 'zone_redundancy_enabled        = true', 'zone_redundancy_enabled        = false'),
  breach('without an image there are the vault, the database and the way in, and nothing that runs', 'identities.tf', 'local.serves ? ["server"] : []', '["server"]'),
  ['the jobs can run before any server does'],
  breach('none: no reader, and the server is told of a socket where nobody listens', 'settings.tf', 'var.serverless.reader == "accept-without-walls" ? { READ_WITHOUT_WALLS = "accept" }', 'var.serverless.reader != "closed" ? { READ_WITHOUT_WALLS = var.serverless.reader }'),
  ['only these words have the server read documents itself'],
  breach('limits are passed on', 'settings.tf', '    var.serverless.environment,\n', '    { for name, value in var.serverless.environment : name => "1" },\n'),
  ['the collector of telemetry is passed on'],
  breach('its credential comes by reference, from a place of its own', 'apps.tf', 'upper(replace(env.key, "-", "_"))', 'upper(env.key)'),
  breach('another word brings a new revision', 'settings.tf', '{ RESTARTED = var.serverless.restarted }', '{ RESTARTED = "once" }'),
  breach('the vault is reached from that one address', 'secrets.tf', 'ip_rules       = var.key_vault_open_to', 'ip_rules       = []'),
];

const cluster: readonly Breach[] = [
  breach('without an image the chart is not installed', 'cluster.tf', '!local.serverless && var.image != "" ? 1 : 0', '!local.serverless ? 1 : 0'),
  breach('the values of the operator, then what the module knows', 'cluster.tf', 'timeout = 600', 'timeout = 300'),
  breach('the image by its digest, and the subnet of the database for the policy of the network', 'cluster.tf', 'cidr = var.cluster.subnet_prefix', 'cidr = "10.0.0.0/8"'),
  breach('the database is in the network of the cluster, and its name is known there', 'network.tf', 'azurerm_virtual_network.own[0].id : var.cluster.network', 'azurerm_virtual_network.own[0].id : "${var.cluster.network}-2"'),
  breach('the database is as closed as with Container Apps', 'database.tf', 'public_network_access_enabled = false', 'public_network_access_enabled = true'),
  breach('the vault is closed, and waits for the secrets', 'secrets.tf', 'length(var.key_vault_open_to) > 0', 'true'),
  breach('nothing of Container Apps, no way in beside that of the cluster, and no identity with a right', 'network.tf', 'resource "azurerm_virtual_network" "own" {\n  count               = local.serverless ? 1 : 0', 'resource "azurerm_virtual_network" "own" {\n  count               = 1'),
];

export const AZURE: Breaches = { serverless, cluster };
