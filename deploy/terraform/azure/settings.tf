locals {
  # Names that are the only ones of their kind in the world.
  unique = "${var.name}-${substr(sha256("${var.subscription} ${var.name} ${var.region}"), 0, 6)}"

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
  config       = { for name in local.config_files : name => file("${var.serverless.config_directory}/${name}") }
  # What the settings, the routes and the collector of telemetry ask for, and nobody has a place for: found here and not by the first customer.
  asked   = distinct(flatten([[for text in values(local.config) : [for found in regexall("\"([a-z][a-z0-9-]*):([^\"/][^\"]*)\"", text) : "${found[0]}:${found[1]}" if contains(["env", "file"], found[0])]], [for name, value in try(var.serverless.environment, {}) : can(regex("^env:[A-Z][A-Z0-9_]*$", value)) ? value : "TELEMETRY_HEADERS_REF, which is no reference" if name == "TELEMETRY_HEADERS_REF"]]))
  given   = [for name in local.server_secrets : "env:${lookup(local.as, name, upper(replace(name, "-", "_")))}"]
  nowhere = setsubtract(local.asked, setsubtract(local.given, ["env:PGPASSWORD", "env:SIGNING_KEY", "env:WRAPPING_KEY"]))

  # Of every server.
  environment = !local.serverless ? {} : merge(
    {
      APP_ENV            = "production"
      STORE              = "postgres"
      STORE_URL_REF      = "env:DATABASE_URL"
      DATABASE_URL       = local.database_url["ameen_service"]
      SIGNING_KEY_REF    = "env:SIGNING_KEY"
      WRAPPING_KEY_REF   = "env:WRAPPING_KEY"
      SETTINGS_PATH      = "/config/settings.json"
      MODEL_PROVIDER     = var.serverless.model_provider
      MODEL_ROUTES       = "/config/model-routes.json"
      MODEL_FIRST_START  = var.serverless.model_first_start
      PACKS_TRUSTED_KEYS = "/config/pack-keys.json"
      TRUSTED_PROXIES    = join(",", var.serverless.trusted_proxies)
      # The host is in Host, as the customer asked for it. What the client writes into X-Forwarded-Host is handed on, and not believed.
      FORWARDED_HOST = "ignore"
      # The way in keeps a connection on which nothing happens for four minutes. The server keeps it longer, or a request would now and then come on one that is closed.
      KEEP_ALIVE_MS = "245000"
      REGION        = var.region
    },
    # With "none" nobody listens there, and the server reads nothing by itself instead.
    var.serverless.reader == "accept-without-walls" ? { READ_WITHOUT_WALLS = "accept" } : { READER_SOCKET = "/run/ameen-reader/reader.sock" },
    var.serverless.restarted == "" ? {} : { RESTARTED = var.serverless.restarted },
    var.serverless.environment,
  )
  closed = local.serverless && try(var.serverless.reader, "") == "closed"
}
