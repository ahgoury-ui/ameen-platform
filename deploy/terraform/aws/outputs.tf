output "address" {
  description = "Where the names of your hosts must lead (CNAME, or an alias in Route 53)."
  value       = one(aws_lb.front[*].dns_name)
}

output "secrets" {
  description = "The places in Secrets Manager that wait for a value of yours."
  value       = { for name, one in aws_secretsmanager_secret.this : name => one.name }
}

output "database_instance" {
  description = "The name of the instance."
  value       = aws_db_instance.this.identifier
}

output "database_administrator" {
  description = "The secret in which RDS keeps the administrator's password."
  value       = one(aws_db_instance.this.master_user_secret[*].secret_arn)
}

output "database_door" {
  description = "The security group that says who reaches the database. A restored one needs it as well."
  value       = aws_security_group.database.id
}

output "database_address" {
  description = "Where the database is, for the addresses in a cluster. Another instance has another one."
  value       = aws_db_instance.this.address
}

output "database_url" {
  description = "How each role reaches the database. No password is in it."
  value       = local.database_url
}

output "jobs" {
  description = "Where the jobs of the schema run, as aws ecs run-task takes it."
  value       = local.serverless ? "awsvpcConfiguration={subnets=[${join(",", [for one in aws_subnet.tasks : one.id])}],securityGroups=[${aws_security_group.jobs[0].id}],assignPublicIp=DISABLED}" : null
}

output "chart_values" {
  description = "What the module says to the chart beside your values."
  value       = local.chart_values
}
