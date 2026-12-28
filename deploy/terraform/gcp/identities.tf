# Three identities, none with a role in the project. Each may read the secrets named here, one by one, and may do nothing else.
locals {
  reads = !local.serverless ? {} : {
    server  = local.server_secrets
    migrate = ["owner-password"]
    roles   = ["admin-password", "owner-password", "service-password"]
  }
  reads_config = !local.serverless ? {} : {
    server  = keys(local.config)
    migrate = ["database-ca"]
    roles   = ["database-ca"]
  }
}

resource "google_service_account" "this" {
  for_each     = local.reads
  account_id   = "${var.name}-${each.key}"
  display_name = "Ameen Platform: ${each.key}"
}

resource "google_secret_manager_secret_iam_member" "reads" {
  for_each  = merge([for who, names in local.reads : { for name in names : "${who} ${name}" => { who = who, name = name } }]...)
  secret_id = google_secret_manager_secret.this[each.value.name].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.this[each.value.who].email}"
}

resource "google_secret_manager_secret_iam_member" "reads_config" {
  for_each  = merge([for who, names in local.reads_config : { for name in names : "${who} ${name}" => { who = who, name = name } }]...)
  secret_id = google_secret_manager_secret.config[each.value.name].id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.this[each.value.who].email}"
}
