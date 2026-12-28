# Two jobs that somebody starts, inside the network of the database: who is outside does not reach it.
locals {
  job = !local.jobs ? {} : {
    # Once, before the first migration, and again to change the two passwords.
    roles = {
      program     = "tools/make-roles.mjs"
      environment = { ADMIN_URL_REF = "env:ADMIN_URL", ADMIN_URL = local.database_url["ameen_admin"], ADMIN_PASSWORD_REF = "env:ADMIN_PASSWORD", OWNER_PASSWORD_REF = "env:OWNER_PASSWORD", SERVICE_PASSWORD_REF = "env:SERVICE_PASSWORD" }
      # What RDS keeps is a JSON object, of which one field is asked for.
      secrets = { ADMIN_PASSWORD = "${local.reads.roles["admin-password"]}:password::", OWNER_PASSWORD = local.reads.roles["owner-password"], SERVICE_PASSWORD = local.reads.roles["service-password"] }
    }
    # Before the servers of each new release. It alone has the owner of the tables.
    migrate = {
      program = "tools/migrate.mjs"
      # Nothing is signed there; the settings cannot be read without a name.
      environment = { STORE = "postgres", STORE_URL_REF = "env:DATABASE_URL", DATABASE_URL = local.database_url["ameen_owner"], SIGNING_KEY_REF = "env:NOT_USED" }
      secrets     = { PGPASSWORD = local.reads.migrate["owner-password"] }
    }
  }
}

resource "aws_ecs_task_definition" "job" {
  for_each                 = local.job
  family                   = "${var.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.this[each.key].arn
  container_definitions = jsonencode([
    merge(local.place.schema_image, { logConfiguration = local.log[each.key] }),
    merge(local.walls, {
      name             = "job"
      image            = var.schema_image
      essential        = true
      user             = "65532:0"
      memory           = 512
      command          = [each.value.program]
      dependsOn        = [{ containerName = "place", condition = "SUCCESS" }]
      environment      = [for name, value in each.value.environment : { name = name, value = value }]
      secrets          = [for name, arn in each.value.secrets : { name = name, valueFrom = arn }]
      mountPoints      = [{ sourceVolume = "config", containerPath = "/config", readOnly = true }]
      logConfiguration = local.log[each.key]
    }),
  ])

  volume {
    name = "config"
  }

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }

  depends_on = [aws_iam_role_policy.this, terraform_data.settings]
}
