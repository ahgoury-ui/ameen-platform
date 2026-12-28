# Three identities. Each may read the secrets named here, one by one, and write into one log, and may do nothing else.
# They belong to ECS, which starts the tasks: the programs in the tasks have no identity at all (no task role).
data "aws_caller_identity" "this" {}

locals {
  reads = !local.serverless ? {} : {
    server  = { for name in local.server_secrets : name => aws_secretsmanager_secret.this[name].arn }
    migrate = { owner-password = aws_secretsmanager_secret.this["owner-password"].arn }
    roles = {
      admin-password   = one(aws_db_instance.this.master_user_secret[*].secret_arn)
      owner-password   = aws_secretsmanager_secret.this["owner-password"].arn
      service-password = aws_secretsmanager_secret.this["service-password"].arn
    }
  }
}

resource "aws_cloudwatch_log_group" "this" {
  count             = local.serverless ? 1 : 0
  name              = "/${var.name}"
  retention_in_days = 90
}

resource "aws_iam_role" "this" {
  for_each = local.reads
  name     = "${var.name}-${each.key}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
      # For the tasks of this account and nobody else's.
      Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.this.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "this" {
  for_each = local.reads
  name     = "starts-the-task"
  role     = aws_iam_role.this[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = values(each.value) },
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["${aws_cloudwatch_log_group.this[0].arn}:*"] },
    ]
  })
}
