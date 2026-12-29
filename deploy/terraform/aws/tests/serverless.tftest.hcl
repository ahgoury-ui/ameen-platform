# ECS on Fargate, with a stand-in for the provider: nothing is asked of AWS, and nothing here was ever applied there.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["eu-central-1a", "eu-central-1b", "eu-central-1c"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      address            = "ameen.example.eu-central-1.rds.amazonaws.com"
      master_user_secret = [{ kms_key_id = "", secret_arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:rds!db-1", secret_status = "active" }]
    }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/one" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:eu-central-1:123456789012:log-group:/ameen" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/ameen/1", dns_name = "ameen-1.eu-central-1.elb.amazonaws.com" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/ameen-edge/1" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:listener/app/ameen/1/1" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:eu-central-1:123456789012:task-definition/ameen:1" }
  }
}
mock_provider "helm" {}

# A stand-in gives every resource of one kind the same id. Where the tests tell two apart, each has its own.
override_resource {
  target = aws_security_group.front[0]
  values = { id = "sg-front" }
}
override_resource {
  target = aws_security_group.server[0]
  values = { id = "sg-server" }
}
override_resource {
  target = aws_security_group.jobs[0]
  values = { id = "sg-jobs" }
}
override_resource {
  target = aws_security_group.database
  values = { id = "sg-database" }
}
override_resource {
  target = aws_subnet.public["a"]
  values = { id = "subnet-public-a" }
}
override_resource {
  target = aws_subnet.public["b"]
  values = { id = "subnet-public-b" }
}
override_resource {
  target = aws_subnet.tasks["a"]
  values = { id = "subnet-tasks-a" }
}
override_resource {
  target = aws_subnet.tasks["b"]
  values = { id = "subnet-tasks-b" }
}
override_resource {
  target = aws_subnet.database["a"]
  values = { id = "subnet-database-a" }
}
override_resource {
  target = aws_subnet.database["b"]
  values = { id = "subnet-database-b" }
}
override_resource {
  target = aws_secretsmanager_secret.this["service-password"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:service-password" }
}
override_resource {
  target = aws_secretsmanager_secret.this["owner-password"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:owner-password" }
}
override_resource {
  target = aws_secretsmanager_secret.this["signing-key"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:signing-key" }
}
override_resource {
  target = aws_secretsmanager_secret.this["wrapping-key"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:wrapping-key" }
}
override_resource {
  target = aws_secretsmanager_secret.this["api-key-pepper"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:api-key-pepper" }
}
override_resource {
  target = aws_secretsmanager_secret.this["model-key"]
  values = { arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:model-key" }
}

variables {
  account      = "123456789012"
  region       = "eu-central-1"
  runs_on      = "serverless"
  schema_image = "ghcr.io/example/ameen@sha256:1111111111111111111111111111111111111111111111111111111111111111"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  serverless = {
    config_directory = "tests/config"
    reader           = "closed"
    hosts            = ["platform.example", "chat.shop.example"]
    certificate_arn  = "arn:aws:acm:eu-central-1:123456789012:certificate/one"
    model_provider   = "own"
  }
}

run "everything" {
  assert {
    condition     = aws_db_instance.this.publicly_accessible == false && alltrue([for one in aws_subnet.database : one.map_public_ip_on_launch != true]) && length([for one in concat(values(aws_route_table_association.public), values(aws_route_table_association.tasks)) : one if contains([for net in aws_subnet.database : net.id], one.subnet_id)]) == 0
    error_message = "the database has no public address, and its subnets no way out"
  }
  assert {
    condition     = toset([for one in aws_vpc_security_group_ingress_rule.database : "${one.from_port}-${one.to_port} ${one.referenced_security_group_id}"]) == toset(["5432-5432 ${aws_security_group.server[0].id}", "5432-5432 ${aws_security_group.jobs[0].id}"]) && aws_db_instance.this.vpc_security_group_ids == toset([aws_security_group.database.id])
    error_message = "the database is reached by the tasks alone"
  }
  assert {
    condition     = one(aws_db_parameter_group.this.parameter).name == "rds.force_ssl" && one(aws_db_parameter_group.this.parameter).value == "1" && aws_db_instance.this.parameter_group_name == aws_db_parameter_group.this.name && alltrue([for url in values(output.database_url) : endswith(url, "?sslmode=verify-full&sslrootcert=/config/database-ca.pem")])
    error_message = "TLS to the database is required, and the server is checked"
  }
  assert {
    condition     = aws_db_instance.this.deletion_protection && aws_db_instance.this.skip_final_snapshot == false && aws_db_instance.this.delete_automated_backups == false
    error_message = "the database is protected from removal, and leaves a copy when it is removed all the same"
  }
  assert {
    condition     = aws_db_instance.this.backup_retention_period == 14 && aws_db_instance.this.multi_az && aws_db_instance.this.storage_encrypted
    error_message = "copies, a point in time to go back to, a second zone, and an encrypted disk"
  }
  assert {
    condition     = aws_db_instance.this.engine_version == "17"
    error_message = "the version that is tested, which has the extension vector"
  }
  assert {
    condition     = aws_db_instance.this.manage_master_user_password && aws_db_instance.this.password == null
    error_message = "the administrator's password is made and kept by RDS"
  }

  assert {
    condition     = toset(keys(aws_secretsmanager_secret.this)) == toset(["owner-password", "service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"])
    error_message = "a place for each secret"
  }
  assert {
    condition = { for who, one in aws_iam_role_policy.this : who => { for statement in jsondecode(one.policy).Statement : join(" ", statement.Action) => toset(statement.Resource) } } == {
      server = {
        "secretsmanager:GetSecretValue"          = toset([for name in ["service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"] : "arn:aws:secretsmanager:eu-central-1:123456789012:secret:${name}"])
        "logs:CreateLogStream logs:PutLogEvents" = toset(["arn:aws:logs:eu-central-1:123456789012:log-group:/ameen:*"])
      }
      migrate = {
        "secretsmanager:GetSecretValue"          = toset(["arn:aws:secretsmanager:eu-central-1:123456789012:secret:owner-password"])
        "logs:CreateLogStream logs:PutLogEvents" = toset(["arn:aws:logs:eu-central-1:123456789012:log-group:/ameen:*"])
      }
      roles = {
        "secretsmanager:GetSecretValue"          = toset(["arn:aws:secretsmanager:eu-central-1:123456789012:secret:rds!db-1", "arn:aws:secretsmanager:eu-central-1:123456789012:secret:owner-password", "arn:aws:secretsmanager:eu-central-1:123456789012:secret:service-password"])
        "logs:CreateLogStream logs:PutLogEvents" = toset(["arn:aws:logs:eu-central-1:123456789012:log-group:/ameen:*"])
      }
    }
    error_message = "each identity reads its own secrets and writes one log, and nothing else"
  }
  assert {
    condition     = alltrue([for one in aws_iam_role.this : jsondecode(one.assume_role_policy).Statement[0].Principal == { Service = "ecs-tasks.amazonaws.com" } && jsondecode(one.assume_role_policy).Statement[0].Condition.StringEquals["aws:SourceAccount"] == "123456789012"])
    error_message = "only tasks of this account are given an identity"
  }
  assert {
    condition     = alltrue([for one in concat(values(aws_ecs_task_definition.server), values(aws_ecs_task_definition.job)) : one.task_role_arn == null]) && alltrue([for one in aws_ecs_service.server : one.enable_execute_command == false])
    error_message = "the programs have no identity of AWS, and nobody opens a shell in a task"
  }

  assert {
    condition = alltrue([for one in aws_ecs_task_definition.server : alltrue([for container in jsondecode(one.container_definitions) : container.image == var.image])]) && alltrue([
    for one in aws_ecs_task_definition.job : alltrue([for container in jsondecode(one.container_definitions) : container.image == var.schema_image])])
    error_message = "the image by its digest, and the jobs from the one that goes ahead"
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.customers[0].from_port == 443 && aws_vpc_security_group_ingress_rule.customers[0].to_port == 443 && aws_vpc_security_group_ingress_rule.server_from_front[0].referenced_security_group_id == aws_security_group.front[0].id && alltrue([for one in aws_ecs_service.server : one.network_configuration[0].assign_public_ip == false && toset(one.network_configuration[0].subnets) == toset([for net in aws_subnet.tasks : net.id])])
    error_message = "one port is open to the world, that of the load balancer, and it alone reaches the server"
  }
  assert {
    condition     = aws_lb_listener.front[0].protocol == "HTTPS" && startswith(aws_lb_listener.front[0].ssl_policy, "ELBSecurityPolicy-TLS13-1-2-") && aws_lb_listener.front[0].certificate_arn == "arn:aws:acm:eu-central-1:123456789012:certificate/one"
    error_message = "it speaks TLS 1.2 or later, with the certificate of the operator"
  }
  assert {
    condition     = aws_lb_listener.front[0].ssl_policy == "ELBSecurityPolicy-TLS13-1-2-PQ-2025-09"
    error_message = "the load balancer offers the hybrid key exchange to a client that asks for it"
  }
  assert {
    condition     = aws_lb_listener.front[0].default_action[0].type == "fixed-response" && aws_lb_listener.front[0].default_action[0].fixed_response[0].status_code == "404"
    error_message = "any other host and path, health among them, is answered with 404 by the load balancer"
  }
  assert {
    condition = toset(flatten([for rule in aws_lb_listener_rule.platform : [for pair in setproduct(flatten([for one in rule.condition : [for header in one.host_header : tolist(header.values)]]), flatten([for one in rule.condition : [for path in one.path_pattern : tolist(path.values)]])) : join("", pair)]])) == toset(flatten([
    for host in ["platform.example", "chat.shop.example"] : [for path in ["/v1/*", "/widget", "/widget/*", "/widget.js", "/admin", "/admin/*", "/openapi.json"] : "${host}${path}"]]))
    error_message = "the paths of customers and staff, on the hosts that were named"
  }
  assert {
    condition     = toset(keys(aws_ecs_service.server)) == toset(["edge", "worker"]) && length(aws_ecs_service.server["edge"].load_balancer) == 1 && length(aws_ecs_service.server["worker"].load_balancer) == 0
    error_message = "only the one that serves requests is behind the load balancer"
  }

  assert {
    condition = alltrue([for role in ["edge", "worker"] : { for env in jsondecode(aws_ecs_task_definition.server[role].container_definitions)[1].environment : env.name => env.value } == {
      APP_ENV            = "production"
      DATABASE_URL       = "postgres://ameen_service@ameen.example.eu-central-1.rds.amazonaws.com:5432/ameen?sslmode=verify-full&sslrootcert=/config/database-ca.pem"
      FORWARDED_HOST     = "ignore"
      KEEP_ALIVE_MS      = "125000"
      MODEL_FIRST_START  = "ask"
      MODEL_PROVIDER     = "own"
      MODEL_ROUTES       = "/config/model-routes.json"
      PACKS_TRUSTED_KEYS = "/config/pack-keys.json"
      READER_SOCKET      = "/run/ameen-reader/reader.sock"
      REGION             = "eu-central-1"
      ROLE               = role
      SETTINGS_PATH      = "/config/settings.json"
      SIGNING_KEY_REF    = "env:SIGNING_KEY"
      WRAPPING_KEY_REF   = "env:WRAPPING_KEY"
      STORE              = "postgres"
      STORE_URL_REF      = "env:DATABASE_URL"
      TRUSTED_PROXIES    = "10.90.0.0/24,10.90.1.0/24"
    }])
    error_message = "what a server is told"
  }
  assert {
    condition     = aws_lb.front[0].idle_timeout == 120 && aws_lb.front[0].preserve_host_header && aws_lb.front[0].xff_header_processing_mode == "append" && aws_lb.front[0].drop_invalid_header_fields
    error_message = "the load balancer waits longer than a turn takes and less long than the server, and tells the host and the customer"
  }
  assert {
    condition = alltrue([for role in ["edge", "worker"] : { for one in jsondecode(aws_ecs_task_definition.server[role].container_definitions)[1].secrets : one.name => one.valueFrom } == {
    for name, place in { PGPASSWORD = "service-password", SIGNING_KEY = "signing-key", WRAPPING_KEY = "wrapping-key", API_KEY_PEPPER = "api-key-pepper", MODEL_KEY = "model-key" } : name => "arn:aws:secretsmanager:eu-central-1:123456789012:secret:${place}" }])
    error_message = "secrets come by reference"
  }
  assert {
    condition = { for name, one in aws_ecs_task_definition.job : name => { for secret in jsondecode(one.container_definitions)[1].secrets : secret.name => trimprefix(secret.valueFrom, "arn:aws:secretsmanager:eu-central-1:123456789012:secret:") } } == {
      migrate = { PGPASSWORD = "owner-password" }
      roles   = { ADMIN_PASSWORD = "rds!db-1:password::", OWNER_PASSWORD = "owner-password", SERVICE_PASSWORD = "service-password" }
    }
    error_message = "only the jobs have the owner of the tables and the administrator"
  }
  assert {
    condition     = jsondecode(aws_ecs_task_definition.job["migrate"].container_definitions)[1].command == ["tools/migrate.mjs"] && jsondecode(aws_ecs_task_definition.job["roles"].container_definitions)[1].command == ["tools/make-roles.mjs"]
    error_message = "the schema is the business of two jobs"
  }

  assert {
    condition = alltrue([for one in concat(values(aws_ecs_task_definition.server), values(aws_ecs_task_definition.job)) : alltrue([for index, container in jsondecode(one.container_definitions) :
    container.readonlyRootFilesystem && (index == 0 ? container.user == "0:0" && !container.essential && !can(container.secrets) : contains(["65532:0", "65533:0"], container.user) && container.linuxParameters.capabilities.drop == ["ALL"])])])
    error_message = "nothing is written into an image, no program that stays is root, and the one that is root for a moment has no secret"
  }
  assert {
    condition = alltrue([for one in aws_ecs_task_definition.server : alltrue([for container in slice(jsondecode(one.container_definitions), 2, 3) :
      container.name == "reader" && container.user == "65533:0" && container.memory == 1280 && !container.essential && !can(container.secrets) &&
      container.entryPoint == ["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"] &&
    [for env in container.environment : env.name] == ["READER_SOCKET", "READER_AT_ONCE"] && [for mount in container.mountPoints : mount.sourceVolume] == ["reader"]])])
    error_message = "the reader starts under the filter, with a limit of memory, and is given no secret and no file"
  }

  assert {
    condition     = aws_lb_target_group.edge[0].health_check[0].path == "/readyz" && aws_lb_target_group.edge[0].health_check[0].matcher == "200" && alltrue([for one in aws_ecs_task_definition.server : jsondecode(one.container_definitions)[1].healthCheck.command == ["CMD", "/nodejs/bin/node", "tools/probe.mjs", "/livez"]])
    error_message = "health is asked where the platform answers it"
  }
  assert {
    condition     = alltrue([for one in aws_ecs_task_definition.server : jsondecode(one.container_definitions)[1].stopTimeout == 75]) && tonumber(aws_lb_target_group.edge[0].deregistration_delay) == 65
    error_message = "a turn is finished before the server is told to stop, and the server has 75 seconds to do it"
  }
  assert {
    condition     = aws_ecs_service.server["edge"].desired_count == 2 && aws_ecs_service.server["worker"].desired_count == 2 && aws_appautoscaling_target.server["edge"].max_capacity == 10 && aws_appautoscaling_target.server["edge"].min_capacity == 2 && aws_appautoscaling_target.server["worker"].max_capacity == 2
    error_message = "two of each, always"
  }
  assert {
    condition     = alltrue([for one in aws_ecs_service.server : one.deployment_minimum_healthy_percent == 100 && one.deployment_circuit_breaker[0].enable && one.deployment_circuit_breaker[0].rollback && one.wait_for_steady_state])
    error_message = "a release that does not come up replaces nothing, and is said to have failed"
  }
}

run "places_first" {
  variables {
    image        = ""
    schema_image = ""
  }
  assert {
    condition     = length(aws_ecs_service.server) == 0 && length(aws_ecs_task_definition.server) == 0 && length(aws_ecs_task_definition.job) == 0 && length(aws_secretsmanager_secret.this) == 6 && output.address != null
    error_message = "without an image there are the places, the database and the way in, and nothing that runs"
  }
}

run "schema_ahead" {
  variables {
    image = ""
  }
  assert {
    condition     = length(aws_ecs_task_definition.job) == 2 && length(aws_ecs_service.server) == 0
    error_message = "the jobs can run before any server does"
  }
}

run "nobody_reads" {
  variables {
    serverless = { config_directory = "tests/config", reader = "none", hosts = ["platform.example"], model_provider = "own", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one" }
  }
  assert {
    condition     = alltrue([for one in aws_ecs_task_definition.server : length(jsondecode(one.container_definitions)) == 2 && !contains([for env in jsondecode(one.container_definitions)[1].environment : env.name], "READ_WITHOUT_WALLS") && contains([for env in jsondecode(one.container_definitions)[1].environment : env.name], "READER_SOCKET")])
    error_message = "none: no reader, and the server is told of a socket where nobody listens"
  }
}

run "accepted_by_name" {
  variables {
    serverless = { config_directory = "tests/config", reader = "accept-without-walls", hosts = ["platform.example"], model_provider = "own", certificate_arn = "arn:aws:acm:eu-central-1:123456789012:certificate/one", more_secrets = ["model-key", "collector-headers"], environment = { LIMIT_TURN_TIMEOUT_MS = "30000", TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS" }, restarted = "2026-12-28" }
  }
  assert {
    condition     = alltrue([for one in aws_ecs_task_definition.server : { for env in jsondecode(one.container_definitions)[1].environment : env.name => env.value }["READ_WITHOUT_WALLS"] == "accept" && !contains([for env in jsondecode(one.container_definitions)[1].environment : env.name], "READER_SOCKET")])
    error_message = "only these words have the server read documents itself"
  }
  assert {
    condition     = { for env in jsondecode(aws_ecs_task_definition.server["worker"].container_definitions)[1].environment : env.name => env.value }["LIMIT_TURN_TIMEOUT_MS"] == "30000"
    error_message = "limits are passed on"
  }
  assert {
    condition     = { for env in jsondecode(aws_ecs_task_definition.server["worker"].container_definitions)[1].environment : env.name => env.value }["TELEMETRY_ENDPOINT"] == "https://collector.example"
    error_message = "the collector of telemetry is passed on"
  }
  assert {
    condition     = contains([for one in jsondecode(aws_ecs_task_definition.server["worker"].container_definitions)[1].secrets : one.name], "COLLECTOR_HEADERS")
    error_message = "its credential comes by reference, from a place of its own"
  }
  assert {
    condition     = { for env in jsondecode(aws_ecs_task_definition.server["edge"].container_definitions)[1].environment : env.name => env.value }["RESTARTED"] == "2026-12-28"
    error_message = "another word brings a new revision"
  }
}
