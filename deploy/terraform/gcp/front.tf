# The one way in: a load balancer of the vendor, over TLS, for the paths of customers and staff. Everything else is answered by it with 404.
resource "google_compute_global_address" "front" {
  count = local.serverless ? 1 : 0
  name  = var.name
}

# One for each host: a certificate for several is made only when all of them lead here.
resource "google_compute_managed_ssl_certificate" "front" {
  for_each = local.serverless ? toset(var.serverless.hosts) : toset([])
  name     = "${var.name}-${substr(sha256(each.key), 0, 12)}"

  managed {
    domains = [each.key]
  }

  lifecycle {
    # Without this one whose host is taken away would have to go while the way in still uses it, which Google refuses.
    create_before_destroy = true
  }
}

# The hybrid key exchange X25519MLKEM768 is on for a load balancer with an SSL policy unless the policy puts it off, and this one
# does not (docs/guides/edge.md). Ask the address with tools/check-edge.mjs once the certificate is there.
resource "google_compute_ssl_policy" "front" {
  count           = local.serverless ? 1 : 0
  name            = var.name
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_region_network_endpoint_group" "edge" {
  count                 = local.serverless ? 1 : 0
  name                  = "${var.name}-edge"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    # By its name: the way in stays while nothing serves.
    service = "${var.name}-edge"
  }
}

resource "google_compute_backend_service" "edge" {
  count                 = local.serverless ? 1 : 0
  name                  = "${var.name}-edge"
  load_balancing_scheme = "EXTERNAL_MANAGED"

  backend {
    group = google_compute_region_network_endpoint_group.edge[0].id
  }
}

resource "google_compute_url_map" "front" {
  count           = local.serverless ? 1 : 0
  name            = var.name
  default_service = google_compute_backend_service.edge[0].id

  # A map must name a service for the rest. Nothing of the rest reaches it.
  default_route_action {
    fault_injection_policy {
      abort {
        http_status = 404
        percentage  = 100
      }
    }
  }

  host_rule {
    hosts        = var.serverless.hosts
    path_matcher = "platform"
  }

  path_matcher {
    name            = "platform"
    default_service = google_compute_backend_service.edge[0].id

    default_route_action {
      fault_injection_policy {
        abort {
          http_status = 404
          percentage  = 100
        }
      }
    }
    path_rule {
      paths   = ["/v1/*", "/widget", "/widget/*", "/widget.js", "/admin", "/admin/*", "/openapi.json"]
      service = google_compute_backend_service.edge[0].id
    }
  }
}

resource "google_compute_target_https_proxy" "front" {
  count            = local.serverless ? 1 : 0
  name             = var.name
  url_map          = google_compute_url_map.front[0].id
  ssl_policy       = google_compute_ssl_policy.front[0].id
  ssl_certificates = [for one in google_compute_managed_ssl_certificate.front : one.id]
}

resource "google_compute_global_forwarding_rule" "front" {
  count                 = local.serverless ? 1 : 0
  name                  = var.name
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.front[0].id
  port_range            = "443"
  target                = google_compute_target_https_proxy.front[0].id
}
