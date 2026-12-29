locals {
  # The kernel gives this program and all it starts no socket for a network (docs/decisions/0103). Where the service does
  # not allow that, the program does not start, and documents are refused.
  reader_command = ["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"]
}

# Requests. Reached by the load balancer alone.
resource "google_cloud_run_v2_service" "edge" {
  count               = local.serves ? 1 : 0
  name                = "${var.name}-edge"
  location            = var.region
  deletion_protection = false
  ingress             = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"
  # Its own address would be a way past the load balancer.
  default_uri_disabled = true
  # Customers have no identity of Google. Who they are is the business of the platform.
  invoker_iam_disabled = true

  template {
    service_account                  = google_service_account.this["server"].email
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"
    max_instance_request_concurrency = 80
    # Longer than the longest turn, which is a minute.
    timeout = "120s"

    scaling {
      min_instance_count = var.serverless.edge.min
      max_instance_count = var.serverless.edge.max
    }

    containers {
      name  = "server"
      image = var.image

      dynamic "env" {
        for_each = merge(local.environment, { ROLE = "edge" })
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = toset(local.server_secrets)
        content {
          name = lookup(local.as, env.key, upper(replace(env.key, "-", "_")))
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this[env.key].secret_id
              version = "latest"
            }
          }
        }
      }

      resources {
        limits = { cpu = "1", memory = "1Gi" }
        # What a turn leaves to be written is written after its answer.
        cpu_idle = false
      }

      ports {
        container_port = 8080
      }
      startup_probe {
        period_seconds    = 5
        timeout_seconds   = 4
        failure_threshold = 30
        http_get {
          path = "/readyz"
          port = 8080
        }
      }
      liveness_probe {
        period_seconds    = 10
        timeout_seconds   = 5
        failure_threshold = 6
        http_get {
          path = "/livez"
          port = 8080
        }
      }
      readiness_probe {
        period_seconds    = 5
        timeout_seconds   = 4
        failure_threshold = 2
        http_get {
          path = "/readyz"
          port = 8080
        }
      }

      dynamic "volume_mounts" {
        for_each = local.config
        content {
          name       = volume_mounts.key
          mount_path = "/config/${volume_mounts.key}"
        }
      }
      dynamic "volume_mounts" {
        for_each = local.closed ? ["reader"] : []
        content {
          name       = "reader"
          mount_path = "/run/ameen-reader"
        }
      }
    }

    dynamic "containers" {
      for_each = local.closed ? ["reader"] : []
      content {
        name    = "reader"
        image   = var.image
        command = local.reader_command
        args    = ["tools/serve-reader.mjs"]

        env {
          name  = "READER_SOCKET"
          value = "/run/ameen-reader/reader.sock"
        }
        env {
          name  = "READER_AT_ONCE"
          value = "2"
        }
        resources {
          limits = { cpu = "1", memory = "1280Mi" }
        }
        volume_mounts {
          name       = "reader"
          mount_path = "/run/ameen-reader"
        }
      }
    }

    dynamic "volumes" {
      for_each = local.config
      content {
        name = volumes.key
        secret {
          secret = google_secret_manager_secret.config[volumes.key].secret_id
          items {
            path    = volumes.value.file
            version = google_secret_manager_secret_version.config[volumes.key].version
          }
        }
      }
    }
    dynamic "volumes" {
      for_each = local.closed ? ["reader"] : []
      content {
        name = "reader"
        empty_dir {
          medium     = "MEMORY"
          size_limit = "1Mi"
        }
      }
    }

    # The database is private; the models and the systems of tenants are public addresses, and go out directly.
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.own[0].id
        subnetwork = google_compute_subnetwork.own[0].id
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.reads, google_secret_manager_secret_iam_member.reads_config, google_compute_forwarding_rule.database, terraform_data.settings]
}

# Jobs. Nobody can ask it anything, and it is not put to sleep while nobody asks.
resource "google_cloud_run_v2_worker_pool" "worker" {
  count               = local.serves ? 1 : 0
  name                = "${var.name}-worker"
  location            = var.region
  deletion_protection = false

  scaling {
    scaling_mode          = "MANUAL"
    manual_instance_count = var.serverless.workers
  }

  template {
    service_account = google_service_account.this["server"].email

    containers {
      name  = "server"
      image = var.image

      dynamic "env" {
        for_each = merge(local.environment, { ROLE = "worker" })
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = toset(local.server_secrets)
        content {
          name = lookup(local.as, env.key, upper(replace(env.key, "-", "_")))
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.this[env.key].secret_id
              version = "latest"
            }
          }
        }
      }

      resources {
        limits = { cpu = "1", memory = "1Gi" }
      }

      startup_probe {
        period_seconds    = 5
        timeout_seconds   = 4
        failure_threshold = 30
        http_get {
          path = "/readyz"
          port = 8080
        }
      }
      liveness_probe {
        period_seconds    = 10
        timeout_seconds   = 5
        failure_threshold = 6
        http_get {
          path = "/livez"
          port = 8080
        }
      }

      dynamic "volume_mounts" {
        for_each = local.config
        content {
          name       = volume_mounts.key
          mount_path = "/config/${volume_mounts.key}"
        }
      }
      dynamic "volume_mounts" {
        for_each = local.closed ? ["reader"] : []
        content {
          name       = "reader"
          mount_path = "/run/ameen-reader"
        }
      }
    }

    dynamic "containers" {
      for_each = local.closed ? ["reader"] : []
      content {
        name    = "reader"
        image   = var.image
        command = local.reader_command
        args    = ["tools/serve-reader.mjs"]

        env {
          name  = "READER_SOCKET"
          value = "/run/ameen-reader/reader.sock"
        }
        env {
          name  = "READER_AT_ONCE"
          value = "2"
        }
        resources {
          limits = { cpu = "1", memory = "1280Mi" }
        }
        volume_mounts {
          name       = "reader"
          mount_path = "/run/ameen-reader"
        }
      }
    }

    dynamic "volumes" {
      for_each = local.config
      content {
        name = volumes.key
        secret {
          secret = google_secret_manager_secret.config[volumes.key].secret_id
          items {
            path    = volumes.value.file
            version = google_secret_manager_secret_version.config[volumes.key].version
          }
        }
      }
    }
    dynamic "volumes" {
      for_each = local.closed ? ["reader"] : []
      content {
        name = "reader"
        empty_dir {
          medium     = "MEMORY"
          size_limit = "1Mi"
        }
      }
    }

    # The database is private; the models and the systems of tenants are public addresses, and go out directly.
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.own[0].id
        subnetwork = google_compute_subnetwork.own[0].id
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.reads, google_secret_manager_secret_iam_member.reads_config, google_compute_forwarding_rule.database, terraform_data.settings]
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
      condition     = contains(keys(try(jsondecode(local.config["model-routes"].text).providers, {})), var.serverless.model_provider)
      error_message = "model-routes.json has no provider ${var.serverless.model_provider}."
    }
    precondition {
      condition     = contains(var.serverless.hosts, try(jsondecode(local.config["settings"].text).consoleHost, ""))
      error_message = "hosts must name the consoleHost of settings.json, or nobody of your staff can sign in."
    }
  }
}
