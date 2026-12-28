# Places without a value. The owner puts one into each, by the commands of the guide, and neither this module nor its state ever has it.
resource "google_secret_manager_secret" "this" {
  for_each            = local.secrets
  secret_id           = "${var.name}-${each.key}"
  deletion_protection = !var.accept_removal_of_the_database

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

# The files of the operator, which hold no secret: Cloud Run mounts files from nowhere else.
resource "google_secret_manager_secret" "config" {
  for_each  = local.config
  secret_id = "${var.name}-config-${each.key}"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_version" "config" {
  for_each    = local.config
  secret      = google_secret_manager_secret.config[each.key].id
  secret_data = each.value.text
  # A changed file is a new version, and the one before is left: a revision that still runs, or that is gone back to, names it by its number.
  deletion_policy = "ABANDON"
}
