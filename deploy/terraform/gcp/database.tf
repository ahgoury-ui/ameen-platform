resource "google_sql_database_instance" "this" {
  name                = coalesce(var.database.instance, var.name)
  region              = var.region
  database_version    = "POSTGRES_17"
  deletion_protection = !var.accept_removal_of_the_database

  settings {
    tier                        = var.database.tier
    edition                     = "ENTERPRISE"
    availability_type           = "REGIONAL"
    disk_type                   = "PD_SSD"
    disk_size                   = var.database.disk_gb
    disk_autoresize             = true
    deletion_protection_enabled = !var.accept_removal_of_the_database
    retain_backups_on_delete    = true

    ip_configuration {
      ipv4_enabled   = false
      ssl_mode       = "ENCRYPTED_ONLY"
      server_ca_mode = "GOOGLE_MANAGED_INTERNAL_CA"

      psc_config {
        psc_enabled               = true
        allowed_consumer_projects = [var.project]
      }
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      start_time                     = "02:00"
      transaction_log_retention_days = min(7, var.database.keep_backups)

      backup_retention_settings {
        retained_backups = var.database.keep_backups
      }
    }

    final_backup_config {
      enabled        = true
      retention_days = 30
    }
  }

  lifecycle {
    # A plan that would destroy it, or put an empty one in its place, is refused as a whole.
    prevent_destroy = !var.accept_removal_of_the_database
  }
}

locals {
  # An authority that has signed this one instance, so checking it is as good as checking a name. It is public.
  database_authority = nonsensitive(join("\n", [for one in google_sql_database_instance.this.server_ca_cert : trimspace(one.cert)]))
  authority_path     = local.serverless ? "/config/database-ca/ca.crt" : "/authority/ca.crt"
  # Without a password: that comes from the key store, beside it.
  database_url = { for role in ["postgres", "ameen_owner", "ameen_service"] : role =>
    "postgres://${role}@${google_compute_address.database.address}:5432/${role == "postgres" ? "postgres" : "ameen"}?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=${local.authority_path}"
  }
}
