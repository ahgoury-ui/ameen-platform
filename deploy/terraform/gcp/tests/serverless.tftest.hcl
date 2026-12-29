# Cloud Run, with a stand-in for the provider: nothing is asked of Google, and nothing here was ever applied there.
mock_provider "google" {
  mock_resource "google_sql_database_instance" {
    defaults = {
      psc_service_attachment_link = "projects/x/regions/europe-west3/serviceAttachments/database"
      server_ca_cert              = [{ cert = "THE CERTIFICATE OF THE INSTANCE", common_name = "", create_time = "", expiration_time = "", sha1_fingerprint = "" }]
    }
  }
  mock_resource "google_compute_address" {
    defaults = { address = "10.90.0.7", id = "projects/x/regions/europe-west3/addresses/database" }
  }
  mock_resource "google_compute_global_address" {
    defaults = { address = "203.0.113.9" }
  }
}
mock_provider "helm" {}

# A stand-in gives every resource of one kind the same id. Where the tests tell two apart, each has its own.
override_resource {
  target = google_service_account.this["server"]
  values = { email = "ameen-server@demo-project.iam.gserviceaccount.com" }
}
override_resource {
  target = google_service_account.this["migrate"]
  values = { email = "ameen-migrate@demo-project.iam.gserviceaccount.com" }
}
override_resource {
  target = google_service_account.this["roles"]
  values = { email = "ameen-roles@demo-project.iam.gserviceaccount.com" }
}
override_resource {
  target = google_secret_manager_secret.this["admin-password"]
  values = { id = "projects/demo-project/secrets/ameen-admin-password" }
}
override_resource {
  target = google_secret_manager_secret.this["owner-password"]
  values = { id = "projects/demo-project/secrets/ameen-owner-password" }
}
override_resource {
  target = google_secret_manager_secret.this["service-password"]
  values = { id = "projects/demo-project/secrets/ameen-service-password" }
}
override_resource {
  target = google_secret_manager_secret.this["signing-key"]
  values = { id = "projects/demo-project/secrets/ameen-signing-key" }
}
override_resource {
  target = google_secret_manager_secret.this["wrapping-key"]
  values = { id = "projects/demo-project/secrets/ameen-wrapping-key" }
}
override_resource {
  target = google_secret_manager_secret.this["api-key-pepper"]
  values = { id = "projects/demo-project/secrets/ameen-api-key-pepper" }
}
override_resource {
  target = google_secret_manager_secret.this["model-key"]
  values = { id = "projects/demo-project/secrets/ameen-model-key" }
}

variables {
  project      = "demo-project"
  region       = "europe-west3"
  runs_on      = "serverless"
  schema_image = "ghcr.io/example/ameen@sha256:1111111111111111111111111111111111111111111111111111111111111111"
  image        = "ghcr.io/example/ameen@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  serverless = {
    config_directory = "tests/config"
    reader           = "closed"
    hosts            = ["platform.example", "chat.shop.example"]
    model_provider   = "own"
  }
}

run "everything" {
  assert {
    condition     = google_sql_database_instance.this.settings[0].ip_configuration[0].ipv4_enabled == false && length(google_sql_database_instance.this.settings[0].ip_configuration[0].authorized_networks) == 0
    error_message = "the database has a public address"
  }
  assert {
    condition     = google_compute_address.database.address_type == "INTERNAL" && google_compute_forwarding_rule.database.ip_address == google_compute_address.database.id && google_compute_forwarding_rule.database.target == google_sql_database_instance.this.psc_service_attachment_link
    error_message = "the database is reached by its internal address alone"
  }
  assert {
    condition     = google_sql_database_instance.this.settings[0].ip_configuration[0].ssl_mode == "ENCRYPTED_ONLY" && alltrue([for url in values(output.database_url) : strcontains(url, "sslmode=verify-ca&sslrootcert=/config/database-ca/ca.crt")])
    error_message = "TLS to the database is required, and the server is checked"
  }
  assert {
    condition     = google_sql_database_instance.this.settings[0].ip_configuration[0].server_ca_mode == "GOOGLE_MANAGED_INTERNAL_CA"
    error_message = "verify-ca is enough only where the authority signs this one instance"
  }
  assert {
    condition     = google_sql_database_instance.this.deletion_protection && google_sql_database_instance.this.settings[0].deletion_protection_enabled
    error_message = "the database is protected from removal, here and at Google"
  }
  assert {
    condition     = google_sql_database_instance.this.settings[0].backup_configuration[0].enabled && google_sql_database_instance.this.settings[0].backup_configuration[0].point_in_time_recovery_enabled && google_sql_database_instance.this.settings[0].availability_type == "REGIONAL"
    error_message = "copies, a point in time to go back to, and a second zone"
  }
  assert {
    condition     = google_sql_database_instance.this.database_version == "POSTGRES_17"
    error_message = "the version that is tested, which has the extension vector"
  }

  assert {
    condition     = toset(keys(google_secret_manager_secret.this)) == toset(["admin-password", "owner-password", "service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"])
    error_message = "a place for each secret"
  }
  assert {
    condition     = toset(keys(google_secret_manager_secret_version.config)) == toset(["settings", "model-routes", "pack-keys", "database-ca"])
    error_message = "the module writes the files of the operator, and into no place of a secret"
  }
  assert {
    condition     = alltrue([for one in google_secret_manager_secret_version.config : one.deletion_policy == "ABANDON"])
    error_message = "the version before stays when a file changes, because a revision that runs still names it"
  }

  assert {
    condition = toset([for one in google_secret_manager_secret_iam_member.reads : "${one.member} ${one.role} ${one.secret_id}"]) == toset([
      for pair in ["server service-password", "server signing-key", "server wrapping-key", "server api-key-pepper", "server model-key", "migrate owner-password", "roles admin-password", "roles owner-password", "roles service-password"] :
      "serviceAccount:${google_service_account.this[split(" ", pair)[0]].email} roles/secretmanager.secretAccessor ${google_secret_manager_secret.this[split(" ", pair)[1]].id}"
    ])
    error_message = "each identity reads its own secrets and no other"
  }
  assert {
    condition     = toset(keys(google_secret_manager_secret_iam_member.reads_config)) == toset(["server settings", "server model-routes", "server pack-keys", "server database-ca", "migrate database-ca", "roles database-ca"])
    error_message = "the files are read by those who need them"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].service_account == google_service_account.this["server"].email && google_cloud_run_v2_worker_pool.worker[0].template[0].service_account == google_service_account.this["server"].email && google_cloud_run_v2_job.this["migrate"].template[0].template[0].service_account == google_service_account.this["migrate"].email && google_cloud_run_v2_job.this["roles"].template[0].template[0].service_account == google_service_account.this["roles"].email
    error_message = "everything runs under the identity that is made for it"
  }

  assert {
    condition = alltrue([for one in concat(google_cloud_run_v2_service.edge[0].template[0].containers, google_cloud_run_v2_worker_pool.worker[0].template[0].containers) : one.image == var.image]) && alltrue([
    for one in google_cloud_run_v2_job.this : one.template[0].template[0].containers[0].image == var.schema_image])
    error_message = "the image by its digest, and the jobs from the one that goes ahead"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" && google_cloud_run_v2_service.edge[0].default_uri_disabled
    error_message = "requests come by the load balancer, and there is no address past it"
  }
  assert {
    condition     = google_compute_global_forwarding_rule.front[0].port_range == "443" && google_compute_ssl_policy.front[0].min_tls_version == "TLS_1_2" && google_compute_target_https_proxy.front[0].ssl_policy == google_compute_ssl_policy.front[0].id
    error_message = "one port is open, and it speaks TLS"
  }
  assert {
    condition     = toset(flatten([for one in google_compute_managed_ssl_certificate.front : one.managed[0].domains])) == toset(["platform.example", "chat.shop.example"])
    error_message = "a certificate for each host"
  }
  assert {
    condition     = toset(one(one(google_compute_url_map.front[0].path_matcher).path_rule).paths) == toset(["/v1/*", "/widget", "/widget/*", "/widget.js", "/admin", "/admin/*", "/openapi.json"]) && one(google_compute_url_map.front[0].host_rule).hosts == toset(["platform.example", "chat.shop.example"])
    error_message = "the paths of customers and staff, on the hosts that were named"
  }
  assert {
    condition = alltrue([for rest in [google_compute_url_map.front[0].default_route_action[0], one(google_compute_url_map.front[0].path_matcher).default_route_action[0]] :
    rest.fault_injection_policy[0].abort[0].http_status == 404 && rest.fault_injection_policy[0].abort[0].percentage == 100])
    error_message = "any other host and path, health among them, is answered with 404 by the load balancer"
  }

  assert {
    condition     = { for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name => env.value }["ROLE"] == "edge" && { for env in google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].env : env.name => env.value }["ROLE"] == "worker"
    error_message = "one serves requests and the other does the jobs"
  }
  assert {
    condition = { for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name => env.value if length(env.value_source) == 0 } == {
      APP_ENV            = "production"
      DATABASE_URL       = "postgres://ameen_service@10.90.0.7:5432/ameen?uselibpqcompat=true&sslmode=verify-ca&sslrootcert=/config/database-ca/ca.crt"
      FORWARDED_HOST     = "ignore"
      MODEL_FIRST_START  = "ask"
      MODEL_PROVIDER     = "own"
      MODEL_ROUTES       = "/config/model-routes/model-routes.json"
      PACKS_TRUSTED_KEYS = "/config/pack-keys/pack-keys.json"
      READER_SOCKET      = "/run/ameen-reader/reader.sock"
      REGION             = "europe-west3"
      ROLE               = "edge"
      SETTINGS_PATH      = "/config/settings/settings.json"
      SHUTDOWN_GRACE_MS  = "5000"
      SIGNING_KEY_REF    = "env:SIGNING_KEY"
      WRAPPING_KEY_REF   = "env:WRAPPING_KEY"
      STORE              = "postgres"
      STORE_URL_REF      = "env:DATABASE_URL"
      TRUSTED_PROXIES    = "203.0.113.9,169.254.0.0/16"
    }
    error_message = "what a server is told"
  }
  assert {
    condition = alltrue([for containers in [google_cloud_run_v2_service.edge[0].template[0].containers, google_cloud_run_v2_worker_pool.worker[0].template[0].containers] :
      { for env in containers[0].env : env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0 } == { PGPASSWORD = "ameen-service-password", SIGNING_KEY = "ameen-signing-key", WRAPPING_KEY = "ameen-wrapping-key", API_KEY_PEPPER = "ameen-api-key-pepper", MODEL_KEY = "ameen-model-key" }
    ])
    error_message = "secrets come by reference"
  }
  assert {
    condition = { for name, job in google_cloud_run_v2_job.this : name => { for env in job.template[0].template[0].containers[0].env : env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0 } } == {
      migrate = { PGPASSWORD = "ameen-owner-password" }
      roles   = { ADMIN_PASSWORD = "ameen-admin-password", OWNER_PASSWORD = "ameen-owner-password", SERVICE_PASSWORD = "ameen-service-password" }
    }
    error_message = "only the jobs have the owner of the tables and the administrator"
  }
  assert {
    condition     = google_cloud_run_v2_job.this["migrate"].template[0].template[0].containers[0].args == tolist(["tools/migrate.mjs"]) && google_cloud_run_v2_job.this["migrate"].template[0].template[0].max_retries == 0
    error_message = "the migration is a job, tried once"
  }

  assert {
    condition = alltrue([for containers in [google_cloud_run_v2_service.edge[0].template[0].containers, google_cloud_run_v2_worker_pool.worker[0].template[0].containers] :
      containers[1].name == "reader" && containers[1].command == tolist(["/usr/bin/setpriv", "--no-new-privs", "--seccomp-filter", "/usr/lib/ameen/no-network.bpf", "/nodejs/bin/node"]) && containers[1].resources[0].limits["memory"] == "1280Mi" &&
      toset([for env in containers[1].env : env.name]) == toset(["READER_SOCKET", "READER_AT_ONCE"]) && toset([for mount in containers[1].volume_mounts : mount.name]) == toset(["reader"])
    ])
    error_message = "the reader starts under the filter, with a limit of memory, and is given no secret and no file"
  }

  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].containers[0].startup_probe[0].http_get[0].path == "/readyz" && google_cloud_run_v2_service.edge[0].template[0].containers[0].readiness_probe[0].http_get[0].path == "/readyz" && google_cloud_run_v2_service.edge[0].template[0].containers[0].liveness_probe[0].http_get[0].path == "/livez" && google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].startup_probe[0].http_get[0].path == "/readyz" && google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].liveness_probe[0].http_get[0].path == "/livez"
    error_message = "health is asked where the platform answers it"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].timeout == "120s"
    error_message = "a turn, which takes a minute at most, is not cut off"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].scaling[0].min_instance_count == 2 && google_cloud_run_v2_service.edge[0].template[0].scaling[0].max_instance_count == 10 && google_cloud_run_v2_worker_pool.worker[0].scaling[0].manual_instance_count == 2
    error_message = "two of each, always"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].containers[0].resources[0].cpu_idle == false
    error_message = "the processor is there between requests as well"
  }
  assert {
    condition     = google_cloud_run_v2_service.edge[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY" && google_cloud_run_v2_service.edge[0].template[0].vpc_access[0].network_interfaces[0].network == google_compute_network.own[0].id
    error_message = "the server is in the network of the database"
  }
}

run "places_first" {
  variables {
    image        = ""
    schema_image = ""
  }
  assert {
    condition     = length(google_cloud_run_v2_service.edge) == 0 && length(google_cloud_run_v2_worker_pool.worker) == 0 && length(google_cloud_run_v2_job.this) == 0 && length(google_secret_manager_secret.this) == 7 && output.address == "203.0.113.9"
    error_message = "without an image there are the places, the database and the way in, and nothing that runs"
  }
}

run "schema_ahead" {
  variables {
    image = ""
  }
  assert {
    condition     = length(google_cloud_run_v2_job.this) == 2 && length(google_cloud_run_v2_service.edge) == 0
    error_message = "the jobs can run before any server does"
  }
}

run "nobody_reads" {
  variables {
    serverless = { config_directory = "tests/config", reader = "none", hosts = ["platform.example"], model_provider = "own" }
  }
  assert {
    condition     = length(google_cloud_run_v2_service.edge[0].template[0].containers) == 1 && !contains([for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name], "READ_WITHOUT_WALLS") && contains([for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name], "READER_SOCKET")
    error_message = "none: no reader, and the server is told of a socket where nobody listens"
  }
}

run "accepted_by_name" {
  variables {
    serverless = { config_directory = "tests/config", reader = "accept-without-walls", hosts = ["platform.example"], model_provider = "own", more_secrets = ["model-key", "collector-headers"], environment = { LIMIT_TURN_TIMEOUT_MS = "30000", TELEMETRY_EXPORTER = "otlp", TELEMETRY_ENDPOINT = "https://collector.example", TELEMETRY_HEADERS_REF = "env:COLLECTOR_HEADERS" }, restarted = "2026-12-28" }
  }
  assert {
    condition     = { for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name => env.value }["READ_WITHOUT_WALLS"] == "accept" && !contains([for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name], "READER_SOCKET")
    error_message = "only these words have the server read documents itself"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].env : env.name => env.value }["LIMIT_TURN_TIMEOUT_MS"] == "30000"
    error_message = "limits are passed on"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].env : env.name => env.value }["TELEMETRY_ENDPOINT"] == "https://collector.example"
    error_message = "the collector of telemetry is passed on"
  }
  assert {
    condition     = try({ for env in google_cloud_run_v2_worker_pool.worker[0].template[0].containers[0].env : env.name => env.value_source[0].secret_key_ref[0].secret if length(env.value_source) > 0 }["COLLECTOR_HEADERS"], "") == "ameen-collector-headers"
    error_message = "its credential comes by reference, from a place of its own"
  }
  assert {
    condition     = { for env in google_cloud_run_v2_service.edge[0].template[0].containers[0].env : env.name => env.value }["RESTARTED"] == "2026-12-28"
    error_message = "another word brings a new revision"
  }
}
