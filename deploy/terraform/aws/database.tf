resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = local.serverless ? [for one in aws_subnet.database : one.id] : var.cluster.subnets
}

resource "aws_db_parameter_group" "this" {
  name   = "${var.name}-postgres17"
  family = "postgres17"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}

resource "aws_db_instance" "this" {
  identifier            = coalesce(var.database.instance, var.name)
  engine                = "postgres"
  engine_version        = "17"
  instance_class        = var.database.class
  allocated_storage     = var.database.disk_gb
  max_allocated_storage = var.database.disk_gb * 10
  storage_type          = "gp3"
  storage_encrypted     = true
  multi_az              = true
  ca_cert_identifier    = "rds-ca-rsa2048-g1"
  parameter_group_name  = aws_db_parameter_group.this.name

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false

  # RDS makes this password, keeps it in Secrets Manager and changes it. The state has the name of the secret.
  username                    = "ameen_admin"
  manage_master_user_password = true

  backup_retention_period   = var.database.keep_backups
  backup_window             = "02:00-02:30"
  copy_tags_to_snapshot     = true
  delete_automated_backups  = false
  deletion_protection       = !var.accept_removal_of_the_database
  skip_final_snapshot       = false
  final_snapshot_identifier = "${coalesce(var.database.instance, var.name)}-last"

  lifecycle {
    # A plan that would destroy it, or put an empty one in its place, is refused as a whole.
    prevent_destroy = !var.accept_removal_of_the_database
  }
}

locals {
  authority_path = local.serverless ? "/config/database-ca.pem" : "/authority/ca.crt"
  # Without a password: that comes from the key store, beside it.
  database_url = { for role in ["ameen_admin", "ameen_owner", "ameen_service"] : role =>
    "postgres://${role}@${aws_db_instance.this.address}:5432/${role == "ameen_admin" ? "postgres" : "ameen"}?sslmode=verify-full&sslrootcert=${local.authority_path}"
  }
}
