resource "aws_ecs_cluster" "this" {
  count = local.serverless ? 1 : 0
  name  = var.name
}

locals {
  log = { for stream in ["edge", "worker", "roles", "migrate"] : stream => {
    logDriver = "awslogs"
    options   = { awslogs-group = "/${var.name}", awslogs-region = var.region, awslogs-stream-prefix = stream, mode = "non-blocking", max-buffer-size = "10m" }
  } }
  walls = { readonlyRootFilesystem = true, privileged = false, linuxParameters = { capabilities = { drop = ["ALL"] } } }

  # ECS mounts no files, and its volumes belong to root. This one writes the operator's files, which hold no secret, and ends before the others begin.
  place = { for image in ["image", "schema_image"] : image => {
    name                   = "place"
    image                  = image == "image" ? var.image : var.schema_image
    essential              = false
    user                   = "0:0"
    readonlyRootFilesystem = true
    command                = ["tools/place-files.mjs"]
    memory                 = 256
    environment = concat(
      [{ name = "PLACE_INTO", value = "/config" }, { name = "PLACE_FILES", value = jsonencode(image == "image" ? local.config : { for name, text in local.config : name => text if name == "database-ca.pem" }) }],
      image == "image" && local.closed ? [{ name = "READER_ROOM", value = "/run/ameen-reader" }] : [],
    )
    mountPoints = concat([{ sourceVolume = "config", containerPath = "/config", readOnly = false }], image == "image" && local.closed ? [{ sourceVolume = "reader", containerPath = "/run/ameen-reader", readOnly = false }] : [])
  } }

  server = { for role in ["edge", "worker"] : role => merge(local.walls, {
    name             = "server"
    image            = var.image
    essential        = true
    user             = "65532:0"
    memory           = 1024
    stopTimeout      = 75
    portMappings     = [{ containerPort = 8080, protocol = "tcp" }]
    dependsOn        = [{ containerName = "place", condition = "SUCCESS" }]
    environment      = [for name, value in merge(local.environment, { ROLE = role }) : { name = name, value = value }]
    secrets          = [for name, arn in try(local.reads.server, {}) : { name = lookup(local.as, name, upper(replace(name, "-", "_"))), valueFrom = arn }]
    healthCheck      = { command = ["CMD", "/nodejs/bin/node", "tools/probe.mjs", "/livez"], interval = 15, timeout = 5, retries = 4, startPeriod = 180 }
    mountPoints      = concat([{ sourceVolume = "config", containerPath = "/config", readOnly = true }], local.closed ? [{ sourceVolume = "reader", containerPath = "/run/ameen-reader", readOnly = true }] : [])
    logConfiguration = local.log[role]
  }) }

  # The kernel gives this program and all it starts no socket for a network (docs/decisions/0103). Where the service does
  # not allow that, the program does not start, and documents are refused.
  reader = { for role in ["edge", "worker"] : role => merge(local.walls, {
    name             = "reader"
    image            = var.image
    essential        = false
    restartPolicy    = { enabled = true, restartAttemptPeriod = 60 }
    user             = "65533:0"
    memory           = 1280
    entryPoint       = ["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"]
    command          = ["tools/serve-reader.mjs"]
    dependsOn        = [{ containerName = "place", condition = "SUCCESS" }]
    environment      = [{ name = "READER_SOCKET", value = "/run/ameen-reader/reader.sock" }, { name = "READER_AT_ONCE", value = "2" }]
    mountPoints      = [{ sourceVolume = "reader", containerPath = "/run/ameen-reader", readOnly = false }]
    logConfiguration = local.log[role]
  }) }
}

resource "aws_ecs_task_definition" "server" {
  for_each                 = local.serves ? toset(["edge", "worker"]) : toset([])
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = local.closed ? 3072 : 2048
  execution_role_arn       = aws_iam_role.this["server"].arn
  container_definitions = jsonencode(concat(
    [merge(local.place.image, { logConfiguration = local.log[each.key] }), local.server[each.key]],
    [for one in [local.reader[each.key]] : one if local.closed],
  ))

  volume {
    name = "config"
  }
  dynamic "volume" {
    for_each = local.closed ? ["reader"] : []
    content {
      name = "reader"
    }
  }

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  depends_on = [terraform_data.settings]
}

# Requests and jobs: only the first is behind the load balancer.
resource "aws_ecs_service" "server" {
  for_each                           = aws_ecs_task_definition.server
  name                               = each.key
  cluster                            = aws_ecs_cluster.this[0].id
  task_definition                    = each.value.arn
  launch_type                        = "FARGATE"
  desired_count                      = each.key == "edge" ? var.serverless.edge.min : var.serverless.workers
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = each.key == "edge" ? 180 : null
  enable_execute_command             = false
  # So that this command says whether the release came up.
  wait_for_steady_state = true

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = [for one in aws_subnet.tasks : one.id]
    security_groups  = [aws_security_group.server[0].id]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = each.key == "edge" ? ["edge"] : []
    content {
      target_group_arn = aws_lb_target_group.edge[0].arn
      container_name   = "server"
      container_port   = 8080
    }
  }

  lifecycle {
    # The number of those that serve is for the scaling by load; to change the number of workers see the guide.
    ignore_changes = [desired_count]
  }

  depends_on = [aws_iam_role_policy.this, aws_lb_listener.front, aws_route.tasks, aws_route_table_association.tasks, aws_vpc_security_group_egress_rule.out, aws_vpc_security_group_egress_rule.to_database]
}

resource "aws_appautoscaling_target" "server" {
  for_each           = aws_ecs_service.server
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${aws_ecs_cluster.this[0].name}/${each.value.name}"
  min_capacity       = each.key == "edge" ? var.serverless.edge.min : var.serverless.workers
  max_capacity       = each.key == "edge" ? var.serverless.edge.max : var.serverless.workers
}

resource "aws_appautoscaling_policy" "edge" {
  count              = local.serves ? 1 : 0
  name               = "processor"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = aws_appautoscaling_target.server["edge"].resource_id

  target_tracking_scaling_policy_configuration {
    target_value = 70

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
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
    precondition {
      condition     = strcontains(local.config["database-ca.pem"], "BEGIN CERTIFICATE")
      error_message = "database-ca.pem must hold the authorities of RDS in ${var.region}, or no server would trust the database."
    }
    precondition {
      condition     = length(jsonencode(local.config)) < 45000
      error_message = "the files of config_directory are too large together: a task has room for 64 KB with everything in it. Take the certificates of this region alone."
    }
  }
}
