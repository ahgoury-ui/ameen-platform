# The chart in a cluster of the customer, with stand-ins for both providers.
mock_provider "google" {
  mock_resource "google_sql_database_instance" {
    defaults = {
      server_ca_cert = [{ cert = "THE CERTIFICATE OF THE INSTANCE", common_name = "", create_time = "", expiration_time = "", sha1_fingerprint = "" }]
    }
  }
  mock_resource "google_compute_address" {
    defaults = { address = "10.4.0.7" }
  }
}
mock_provider "helm" {}

variables {
  project = "demo-project"
  region  = "europe-west3"
  runs_on = "cluster"
  image   = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  cluster = {
    kubeconfig = "tests/config/values.yaml"
    context    = "demo"
    chart      = "../../helm/ameen"
    values     = "tests/config/values.yaml"
    pack_keys  = "tests/config/pack-keys.json"
    network    = "projects/x/global/networks/cluster"
    subnetwork = "projects/x/regions/europe-west3/subnetworks/cluster"
  }
}

run "chart" {
  assert {
    condition     = helm_release.this[0].values[0] == file("tests/config/values.yaml") && helm_release.this[0].values[1] == yamlencode(output.chart_values) && helm_release.this[0].timeout == 600
    error_message = "the values of the operator, then what the module knows"
  }
  assert {
    condition     = output.chart_values.image == { name = "ghcr.io/example/ameen", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" } && output.chart_values.network.database.to[0].ipBlock.cidr == "10.4.0.7/32" && output.chart_values.packKeys == file("tests/config/pack-keys.json")
    error_message = "the image by its digest, and the one address of the database for the policy of the network"
  }
  assert {
    condition     = google_compute_forwarding_rule.database.network == "projects/x/global/networks/cluster" && google_compute_address.database.subnetwork == "projects/x/regions/europe-west3/subnetworks/cluster" && google_compute_address.database.address_type == "INTERNAL"
    error_message = "the database gets an internal address in the network of the cluster"
  }
  assert {
    condition     = google_sql_database_instance.this.settings[0].ip_configuration[0].ipv4_enabled == false && google_sql_database_instance.this.settings[0].ip_configuration[0].ssl_mode == "ENCRYPTED_ONLY" && google_sql_database_instance.this.deletion_protection && strcontains(output.database_url["ameen_service"], "sslmode=verify-ca&sslrootcert=/authority/ca.crt")
    error_message = "the database is as closed as with Cloud Run"
  }
  assert {
    condition     = length(google_secret_manager_secret.this) == 7 && length(google_secret_manager_secret_version.config) == 0
    error_message = "the places are there, and nothing is written into the key store"
  }
  assert {
    condition     = length(google_cloud_run_v2_service.edge) + length(google_cloud_run_v2_worker_pool.worker) + length(google_cloud_run_v2_job.this) + length(google_compute_global_forwarding_rule.front) + length(google_compute_network.own) + length(google_service_account.this) + length(google_secret_manager_secret_iam_member.reads) == 0
    error_message = "nothing of Cloud Run, no way in beside that of the cluster, and no identity with a right"
  }
}

run "places_first" {
  variables {
    image = ""
  }
  assert {
    condition     = length(helm_release.this) == 0 && length(google_secret_manager_secret.this) == 7
    error_message = "without an image the chart is not installed"
  }
}
