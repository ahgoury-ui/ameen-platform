locals {
  serverless = var.runs_on == "serverless"
  # Empty until the operator says which release: the places for the secrets come first.
  serves = local.serverless && var.image != ""
  jobs   = local.serverless && var.schema_image != ""

  # Every secret the platform has here. Nobody but the owner of the project puts a value into one.
  secrets = toset(local.serverless ? concat(["admin-password", "owner-password"], local.server_secrets) : ["admin-password", "owner-password", "service-password", "signing-key", "wrapping-key", "api-key-pepper", "model-key"])
  # What a server reads. Its database password is not named after its place, because the driver looks for PGPASSWORD.
  server_secrets = concat(["service-password", "signing-key", "wrapping-key", "api-key-pepper"], try(var.serverless.more_secrets, []))
  as             = { "service-password" = "PGPASSWORD" }

  config_files = local.serverless ? toset(["settings.json", "model-routes.json", "pack-keys.json"]) : toset([])
  config = merge(
    { for name in local.config_files : trimsuffix(name, ".json") => { file = name, text = file("${var.serverless.config_directory}/${name}") } },
    local.serverless ? { database-ca = { file = "ca.crt", text = local.database_authority } } : {},
  )
  # What the settings, the routes and the collector of telemetry ask for, and nobody has a place for: found here and not by the first customer.
  asked   = distinct(flatten([[for name in local.config_files : [for found in regexall("\"([a-z][a-z0-9-]*):([^\"/][^\"]*)\"", file("${var.serverless.config_directory}/${name}")) : "${found[0]}:${found[1]}" if contains(["env", "file"], found[0])]], [for name, value in try(var.serverless.environment, {}) : can(regex("^env:[A-Z][A-Z0-9_]*$", value)) ? value : "TELEMETRY_HEADERS_REF, which is no reference" if name == "TELEMETRY_HEADERS_REF"]]))
  given   = [for name in local.server_secrets : "env:${lookup(local.as, name, upper(replace(name, "-", "_")))}"]
  nowhere = setsubtract(local.asked, setsubtract(local.given, ["env:PGPASSWORD", "env:SIGNING_KEY", "env:WRAPPING_KEY"]))

  proxies = local.serverless ? concat([google_compute_global_address.front[0].address], var.serverless.trusted_proxies) : []

  # Of every server. Cloud Run says PORT itself.
  environment = !local.serverless ? {} : merge(
    {
      APP_ENV            = "production"
      STORE              = "postgres"
      STORE_URL_REF      = "env:DATABASE_URL"
      DATABASE_URL       = local.database_url["ameen_service"]
      SIGNING_KEY_REF    = "env:SIGNING_KEY"
      WRAPPING_KEY_REF   = "env:WRAPPING_KEY"
      SETTINGS_PATH      = "/config/settings/settings.json"
      MODEL_PROVIDER     = var.serverless.model_provider
      MODEL_ROUTES       = "/config/model-routes/model-routes.json"
      MODEL_FIRST_START  = var.serverless.model_first_start
      PACKS_TRUSTED_KEYS = "/config/pack-keys/pack-keys.json"
      TRUSTED_PROXIES    = join(",", local.proxies)
      # The host is in Host, as the customer asked for it. What the client writes into X-Forwarded-Host is handed on, and not believed.
      FORWARDED_HOST = "ignore"
      # Ten seconds are all there is between the signal and the end. What does not end in time is taken up by another instance.
      SHUTDOWN_GRACE_MS = "5000"
      REGION            = var.region
    },
    # With "none" nobody listens there, and the server reads nothing by itself instead.
    var.serverless.reader == "accept-without-walls" ? { READ_WITHOUT_WALLS = "accept" } : { READER_SOCKET = "/run/ameen-reader/reader.sock" },
    var.serverless.environment,
    var.serverless.restarted == "" ? {} : { RESTARTED = var.serverless.restarted },
  )
  closed = local.serverless && try(var.serverless.reader, "") == "closed"
}
