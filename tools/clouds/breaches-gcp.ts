import type { Breach, Breaches } from './breaches.js';

const breach = (noticed: string, file: string, from: string, to: string, every = false): Breach => [noticed, { file, from, to, every }];

const serverless: readonly Breach[] = [
  breach('the database has a public address', 'database.tf', 'ipv4_enabled   = false', 'ipv4_enabled   = true'),
  breach('the database is reached by its internal address alone', 'network.tf', 'address_type = "INTERNAL"', 'address_type = "EXTERNAL"'),
  breach('TLS to the database is required, and the server is checked', 'database.tf', 'ssl_mode       = "ENCRYPTED_ONLY"', 'ssl_mode       = "ALLOW_UNENCRYPTED_AND_ENCRYPTED"'),
  breach('verify-ca is enough only where the authority signs this one instance', 'database.tf', '"GOOGLE_MANAGED_INTERNAL_CA"', '"GOOGLE_MANAGED_CAS_CA"'),
  breach('the database is protected from removal, here and at Google', 'database.tf', 'deletion_protection = !var.accept_removal_of_the_database', 'deletion_protection = false'),
  breach('copies, a point in time to go back to, and a second zone', 'database.tf', 'point_in_time_recovery_enabled = true', 'point_in_time_recovery_enabled = false'),
  breach('the version that is tested, which has the extension vector', 'database.tf', 'POSTGRES_17', 'POSTGRES_14'),
  breach('a place for each secret', 'settings.tf', 'concat(["admin-password", "owner-password"], local.server_secrets)', 'concat(["admin-password", "owner-password", "one-more"], local.server_secrets)'),
  breach('the module writes the files of the operator, and into no place of a secret', 'settings.tf', '{ database-ca = { file = "ca.crt", text = local.database_authority } }', '{ database-ca = { file = "ca.crt", text = local.database_authority }, more = { file = "x", text = "x" } }'),
  breach('the version before stays when a file changes, because a revision that runs still names it', 'secrets.tf', 'deletion_policy = "ABANDON"', 'deletion_policy = "DELETE"'),
  breach('each identity reads its own secrets and no other', 'identities.tf', 'migrate = ["owner-password"]', 'migrate = ["owner-password", "signing-key"]'),
  breach('the files are read by those who need them', 'identities.tf', 'roles   = ["database-ca"]', 'roles   = ["database-ca", "settings"]'),
  breach('everything runs under the identity that is made for it', 'jobs.tf', 'google_service_account.this[each.key].email', 'google_service_account.this["server"].email'),
  breach('the image by its digest, and the jobs from the one that goes ahead', 'jobs.tf', 'image = var.schema_image', 'image = var.image'),
  breach('requests come by the load balancer, and there is no address past it', 'serverless.tf', '"INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"', '"INGRESS_TRAFFIC_ALL"'),
  breach('one port is open, and it speaks TLS', 'front.tf', 'port_range            = "443"', 'port_range            = "80"'),
  breach('a certificate for each host', 'front.tf', 'domains = [each.key]', 'domains = ["other.example"]'),
  breach('the paths of customers and staff, on the hosts that were named', 'front.tf', '"/openapi.json"]', '"/openapi.json", "/readyz"]'),
  breach('any other host and path, health among them, is answered with 404 by the load balancer', 'front.tf', '          http_status = 404\n          percentage  = 100', '          http_status = 404\n          percentage  = 1'),
  breach('one serves requests and the other does the jobs', 'serverless.tf', 'ROLE = "worker"', 'ROLE = "all"'),
  breach('what a server is told', 'settings.tf', 'APP_ENV            = "production"', 'APP_ENV            = "development"'),
  breach('secrets come by reference', 'settings.tf', '"service-password" = "PGPASSWORD" }', '"service-password" = "PASSWORD" }'),
  breach('only the jobs have the owner of the tables and the administrator', 'jobs.tf', 'secrets     = { PGPASSWORD = "owner-password" }', 'secrets     = { PGPASSWORD = "admin-password" }'),
  breach('the migration is a job, tried once', 'jobs.tf', 'max_retries = 0', 'max_retries = 3'),
  breach('the reader starts under the filter, with a limit of memory, and is given no secret and no file', 'serverless.tf', '"--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", ', '"--no-new-privs", '),
  breach('health is asked where the platform answers it', 'serverless.tf', 'readiness_probe {\n        period_seconds    = 5\n        timeout_seconds   = 4\n        failure_threshold = 2\n        http_get {\n          path = "/readyz"', 'readiness_probe {\n        period_seconds    = 5\n        timeout_seconds   = 4\n        failure_threshold = 2\n        http_get {\n          path = "/livez"'),
  breach('a turn, which takes a minute at most, is not cut off', 'serverless.tf', 'timeout = "120s"', 'timeout = "30s"'),
  breach('two of each, always', 'serverless.tf', 'min_instance_count = var.serverless.edge.min', 'min_instance_count = 0'),
  breach('the processor is there between requests as well', 'serverless.tf', 'cpu_idle = false', 'cpu_idle = true'),
  breach('the server is in the network of the database', 'serverless.tf', 'egress = "PRIVATE_RANGES_ONLY"', 'egress = "ALL_TRAFFIC"', true),
  breach('without an image there are the places, the database and the way in, and nothing that runs', 'settings.tf', 'serves = local.serverless && var.image != ""', 'serves = local.serverless'),
  ['the jobs can run before any server does'],
  breach('none: no reader, and the server is told of a socket where nobody listens', 'settings.tf', 'var.serverless.reader == "accept-without-walls" ? { READ_WITHOUT_WALLS = "accept" }', 'var.serverless.reader != "closed" ? { READ_WITHOUT_WALLS = var.serverless.reader }'),
  ['only these words have the server read documents itself'],
  breach('limits are passed on', 'settings.tf', '    var.serverless.environment,\n', '    { for name, value in var.serverless.environment : name => "1" },\n'),
  ['the collector of telemetry is passed on'],
  breach('its credential comes by reference, from a place of its own', 'serverless.tf', 'upper(replace(env.key, "-", "_"))', 'upper(env.key)', true),
  breach('another word brings a new revision', 'settings.tf', '{ RESTARTED = var.serverless.restarted }', '{ RESTARTED = "once" }'),
];

const cluster: readonly Breach[] = [
  breach('without an image the chart is not installed', 'cluster.tf', '!local.serverless && var.image != "" ? 1 : 0', '!local.serverless ? 1 : 0'),
  breach('the values of the operator, then what the module knows', 'cluster.tf', 'timeout = 600', 'timeout = 300'),
  breach('the image by its digest, and the one address of the database for the policy of the network', 'cluster.tf', '.address}/32"', '.address}/8"'),
  breach('the database gets an internal address in the network of the cluster', 'network.tf', 'address_type = "INTERNAL"', 'address_type = "EXTERNAL"'),
  breach('the database is as closed as with Cloud Run', 'database.tf', 'ipv4_enabled   = false', 'ipv4_enabled   = true'),
  breach('the places are there, and nothing is written into the key store', 'settings.tf', '"api-key-pepper", "model-key"])', '"api-key-pepper"])'),
  breach('nothing of Cloud Run, no way in beside that of the cluster, and no identity with a right', 'network.tf', 'resource "google_compute_network" "own" {\n  count                   = local.serverless ? 1 : 0', 'resource "google_compute_network" "own" {\n  count                   = 1'),
];

export const GCP: Breaches = { serverless, cluster };
