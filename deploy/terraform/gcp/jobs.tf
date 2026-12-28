# Two jobs that somebody starts, inside the network of the database: who is outside does not reach it.
locals {
  job = !local.jobs ? {} : {
    # Once, before the first migration, and again to change the two passwords.
    roles = {
      program     = "tools/make-roles.mjs"
      environment = { ADMIN_URL_REF = "env:ADMIN_URL", ADMIN_URL = local.database_url["postgres"], ADMIN_PASSWORD_REF = "env:ADMIN_PASSWORD", OWNER_PASSWORD_REF = "env:OWNER_PASSWORD", SERVICE_PASSWORD_REF = "env:SERVICE_PASSWORD" }
      secrets     = { ADMIN_PASSWORD = "admin-password", OWNER_PASSWORD = "owner-password", SERVICE_PASSWORD = "service-password" }
    }
    # Before the servers of each new release. It alone has the owner of the tables.
    migrate = {
      program = "tools/migrate.mjs"
      # Nothing is signed there; the settings cannot be read without a name.
      environment = { STORE = "postgres", STORE_URL_REF = "env:DATABASE_URL", DATABASE_URL = local.database_url["ameen_owner"], SIGNING_KEY_REF = "env:NOT_USED" }
      secrets     = { PGPASSWORD = "owner-password" }
    }
  }
}

resource "google_cloud_run_v2_job" "this" {
  for_each            = local.job
  name                = "${var.name}-${each.key}"
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account = google_service_account.this[each.key].email
      # A second try is somebody's decision.
      max_retries = 0
      timeout     = "3600s"

      containers {
        image = var.schema_image
        args  = [each.value.program]

        dynamic "env" {
          for_each = each.value.environment
          content {
            name  = env.key
            value = env.value
          }
        }
        dynamic "env" {
          for_each = each.value.secrets
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = google_secret_manager_secret.this[env.value].secret_id
                version = "latest"
              }
            }
          }
        }
        resources {
          limits = { cpu = "1", memory = "512Mi" }
        }
        volume_mounts {
          name       = "database-ca"
          mount_path = "/config/database-ca"
        }
      }

      volumes {
        name = "database-ca"
        secret {
          secret = google_secret_manager_secret.config["database-ca"].secret_id
          items {
            path    = "ca.crt"
            version = google_secret_manager_secret_version.config["database-ca"].version
          }
        }
      }

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"
        network_interfaces {
          network    = google_compute_network.own[0].id
          subnetwork = google_compute_subnetwork.own[0].id
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.reads, google_secret_manager_secret_iam_member.reads_config, google_compute_forwarding_rule.database]
}
