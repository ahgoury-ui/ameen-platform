import type { Breach, Breaches } from './breaches.js';

const breach = (noticed: string, file: string, from: string, to: string, every = false): Breach => [noticed, { file, from, to, every }];

const serverless: readonly Breach[] = [
  breach('the database has no public address, and its subnets no way out', 'database.tf', 'publicly_accessible    = false', 'publicly_accessible    = true'),
  breach('the database is reached by the tasks alone', 'doors.tf', '{ cluster = var.cluster.security_group }\n  security_group_id            = aws_security_group.database.id\n  referenced_security_group_id = each.value\n  ip_protocol                  = "tcp"\n  from_port                    = 5432', '{ cluster = var.cluster.security_group }\n  security_group_id            = aws_security_group.database.id\n  referenced_security_group_id = each.value\n  ip_protocol                  = "tcp"\n  from_port                    = 0'),
  breach('TLS to the database is required, and the server is checked', 'database.tf', 'value = "1"', 'value = "0"'),
  breach('the database is protected from removal, and leaves a copy when it is removed all the same', 'database.tf', 'deletion_protection       = !var.accept_removal_of_the_database', 'deletion_protection       = false'),
  breach('copies, a point in time to go back to, a second zone, and an encrypted disk', 'database.tf', 'storage_encrypted     = true', 'storage_encrypted     = false'),
  breach('the version that is tested, which has the extension vector', 'database.tf', 'engine_version        = "17"', 'engine_version        = "14"'),
  breach("the administrator's password is made and kept by RDS", 'database.tf', 'manage_master_user_password = true', 'password = "planted"'),
  breach('a place for each secret', 'settings.tf', 'concat(["owner-password"], local.server_secrets)', 'concat(["owner-password", "one-more"], local.server_secrets)'),
  breach('each identity reads its own secrets and writes one log, and nothing else', 'identities.tf', 'Resource = values(each.value)', 'Resource = ["*"]'),
  breach('only tasks of this account are given an identity', 'identities.tf', '"ecs-tasks.amazonaws.com"', '"ec2.amazonaws.com"'),
  breach('the programs have no identity of AWS, and nobody opens a shell in a task', 'tasks.tf', 'enable_execute_command             = false', 'enable_execute_command             = true'),
  breach('the image by its digest, and the jobs from the one that goes ahead', 'jobs.tf', 'image            = var.schema_image', 'image            = var.image'),
  breach('one port is open to the world, that of the load balancer, and it alone reaches the server', 'doors.tf', 'from_port         = 443', 'from_port         = 80', true),
  breach('it speaks TLS 1.2 or later, with the certificate of the operator', 'front.tf', '"ELBSecurityPolicy-TLS13-1-2-PQ-2025-09"', '"ELBSecurityPolicy-2016-08"'),
  // The policy above has neither: a copy is changed once in each place, and each assertion must notice it by itself.
  ['the load balancer offers the hybrid key exchange to a client that asks for it'],
  breach('any other host and path, health among them, is answered with 404 by the load balancer', 'front.tf', 'status_code  = "404"', 'status_code  = "200"'),
  breach('the paths of customers and staff, on the hosts that were named', 'front.tf', '"/openapi.json"]', '"/livez"]'),
  breach('only the one that serves requests is behind the load balancer', 'tasks.tf', 'each.key == "edge" ? ["edge"] : []', '["edge"]'),
  breach('what a server is told', 'settings.tf', 'APP_ENV            = "production"', 'APP_ENV            = "development"'),
  breach('the load balancer waits longer than a turn takes and less long than the server, and tells the host and the customer', 'front.tf', 'preserve_host_header       = true', 'preserve_host_header       = false'),
  breach('secrets come by reference', 'settings.tf', '"service-password" = "PGPASSWORD" }', '"service-password" = "PASSWORD" }'),
  breach('only the jobs have the owner of the tables and the administrator', 'jobs.tf', 'PGPASSWORD = local.reads.migrate["owner-password"]', 'PGPASSWORD = local.reads.roles["admin-password"]'),
  breach('the schema is the business of two jobs', 'jobs.tf', '"tools/migrate.mjs"', '"tools/serve.mjs"'),
  breach('nothing is written into an image, no program that stays is root, and the one that is root for a moment has no secret', 'tasks.tf', '"65532:0"', '"0:0"'),
  breach('the reader starts under the filter, with a limit of memory, and is given no secret and no file', 'tasks.tf', '"--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", ', '"--no-new-privs", '),
  breach('health is asked where the platform answers it', 'front.tf', '"/readyz"', '"/livez"'),
  breach('a turn is finished before the server is told to stop, and the server has 75 seconds to do it', 'tasks.tf', '= 75', '= 30'),
  breach('two of each, always', 'tasks.tf', 'min_capacity       = each.key == "edge" ? var.serverless.edge.min', 'min_capacity       = each.key == "edge" ? 1'),
  breach('a release that does not come up replaces nothing, and is said to have failed', 'tasks.tf', 'rollback = true', 'rollback = false'),
  breach('without an image there are the places, the database and the way in, and nothing that runs', 'settings.tf', 'serves = local.serverless && var.image != ""', 'serves = local.serverless'),
  ['the jobs can run before any server does'],
  breach('none: no reader, and the server is told of a socket where nobody listens', 'settings.tf', 'var.serverless.reader == "accept-without-walls" ? { READ_WITHOUT_WALLS = "accept" }', 'var.serverless.reader != "closed" ? { READ_WITHOUT_WALLS = var.serverless.reader }'),
  ['only these words have the server read documents itself'],
  breach('limits are passed on', 'settings.tf', '    var.serverless.environment,\n', '    { for name, value in var.serverless.environment : name => "1" },\n'),
  ['the collector of telemetry is passed on'],
  breach('its credential comes by reference, from a place of its own', 'tasks.tf', 'upper(replace(name, "-", "_"))', 'upper(name)'),
  breach('another word brings a new revision', 'settings.tf', '{ RESTARTED = var.serverless.restarted }', '{ RESTARTED = "once" }'),
];

const cluster: readonly Breach[] = [
  breach('without an image the chart is not installed', 'cluster.tf', '!local.serverless && var.image != "" ? 1 : 0', '!local.serverless ? 1 : 0'),
  breach('the values of the operator, then what the module knows', 'cluster.tf', 'timeout = 600', 'timeout = 300'),
  breach('the image by its digest, and the subnets of the database for the policy of the network', 'cluster.tf', 'cidr = one.cidr_block', 'cidr = "10.0.0.0/8"'),
  breach('the database is in the network of the cluster, and lets in its pods alone', 'doors.tf', '{ cluster = var.cluster.security_group }', '{ cluster = var.cluster.security_group, more = "sg-2" }'),
  breach('the database is as closed as with ECS', 'database.tf', 'publicly_accessible    = false', 'publicly_accessible    = true'),
  breach('the places are there', 'settings.tf', '"api-key-pepper", "model-key"])', '"api-key-pepper"])'),
  breach('nothing of ECS, no way in beside that of the cluster, and no identity with a right', 'network.tf', 'resource "aws_vpc" "own" {\n  count                = local.serverless ? 1 : 0', 'resource "aws_vpc" "own" {\n  count                = 1'),
];

export const AWS: Breaches = { serverless, cluster };
