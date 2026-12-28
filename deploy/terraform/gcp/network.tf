# A network of the platform's own, with nothing else in it. A cluster has one already.
resource "google_compute_network" "own" {
  count                   = local.serverless ? 1 : 0
  name                    = var.name
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "own" {
  count                    = local.serverless ? 1 : 0
  name                     = var.name
  region                   = var.region
  network                  = google_compute_network.own[0].id
  ip_cidr_range            = "10.90.0.0/24"
  private_ip_google_access = true
}

# The only address of the database: one in this network, that leads to this instance and to nothing else.
resource "google_compute_address" "database" {
  name         = "${var.name}-database"
  region       = var.region
  address_type = "INTERNAL"
  subnetwork   = local.serverless ? google_compute_subnetwork.own[0].id : var.cluster.subnetwork
}

resource "google_compute_forwarding_rule" "database" {
  name                  = "${var.name}-database"
  region                = var.region
  load_balancing_scheme = ""
  network               = local.serverless ? google_compute_network.own[0].id : var.cluster.network
  ip_address            = google_compute_address.database.id
  target                = google_sql_database_instance.this.psc_service_attachment_link
}
