# What an operator must decide has no default. How to use it: docs/guides/clouds.md. Why it is so: docs/decisions/0109.

variable "subscription" {
  type        = string
  description = "The subscription everything is made in, in a resource group of its own: whoever may administer that reaches all of this."
}

variable "region" {
  type        = string
  description = "Where everything runs and every row is kept, such as germanywestcentral."
}

variable "name" {
  type        = string
  default     = "ameen"
  description = "What the names of everything made here begin with."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,14}[a-z0-9]$", var.name))
    error_message = "name: 3 to 16 lowercase letters, digits and hyphens, beginning with a letter."
  }
}

variable "runs_on" {
  type        = string
  description = "serverless: Container Apps. cluster: our chart, in a cluster of yours."

  validation {
    condition     = contains(["serverless", "cluster"], var.runs_on)
    error_message = "runs_on is serverless or cluster."
  }
}

variable "image" {
  type        = string
  default     = ""
  description = "The release that serves, as <name>@sha256:<digest>. Empty: nothing of the platform runs, as before the secrets are filled and during a restore."

  validation {
    condition     = var.image == "" || can(regex("^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$", var.image))
    error_message = "image: a name and a digest, <name>@sha256:<64 digits>. What a tag means can be changed by whoever writes to the registry."
  }
  validation {
    condition     = var.image == "" || var.runs_on == "cluster" || var.schema_image != ""
    error_message = "image: say schema_image first and run its jobs. A server does not start on a database without its tables."
  }
}

variable "schema_image" {
  type        = string
  default     = ""
  description = "The release whose jobs make the roles and bring the tables up to date. It goes ahead of image on an update. With a cluster the chart does it, and this stays empty."

  validation {
    condition     = var.schema_image == "" || can(regex("^[a-z0-9][a-z0-9./:_-]*@sha256:[0-9a-f]{64}$", var.schema_image))
    error_message = "schema_image: a name and a digest, <name>@sha256:<64 digits>."
  }
  validation {
    condition     = var.schema_image == "" || var.runs_on == "serverless"
    error_message = "schema_image is for runs_on = serverless: in a cluster the chart brings the tables up to date."
  }
}

variable "database" {
  type = object({
    # Another name for the server, as after a restore. Said for a new one, it makes a new one.
    instance     = optional(string)
    sku          = optional(string, "GP_Standard_D2ds_v5")
    disk_gb      = optional(number, 32)
    keep_backups = optional(number, 14)
  })
  default     = {}
  description = "The size of the database, one of General Purpose or Memory Optimized, and for how many days it can go back."
}

variable "accept_removal_of_the_database" {
  type        = bool
  default     = false
  description = "Takes the protection from the database. Only to remove everything."
}

variable "key_vault_open_to" {
  type        = list(string)
  default     = []
  description = "Addresses from which the vault is reached while somebody fills it. Empty afterwards."

  validation {
    condition     = alltrue([for one in var.key_vault_open_to : can(regex("^[0-9]{1,3}(\\.[0-9]{1,3}){3}$", one))])
    error_message = "key_vault_open_to: single addresses, such as yours, and no ranges."
  }
}

variable "log_workspace" {
  type        = string
  default     = null
  description = "The id of a Log Analytics workspace of yours for the logs. Without one they are seen while they are written, and kept nowhere."
}

variable "serverless" {
  type = object({
    # A directory with settings.json, model-routes.json and pack-keys.json, whose references are env:NAME.
    config_directory = string
    # closed, none or accept-without-walls (docs/decisions/0107). No default stands in for this decision.
    reader            = string
    hosts             = list(string)
    model_provider    = string
    model_first_start = optional(string, "ask")
    # Secrets beside those the platform always has. model-key is read as env:MODEL_KEY.
    more_secrets = optional(list(string), ["model-key"])
    edge         = optional(object({ min = optional(number, 2), max = optional(number, 10) }), {})
    workers      = optional(number, 2)
    # Whose forwarded headers are believed: those of the way in of Container Apps. See the guide: look at the address of a customer.
    trusted_proxies = optional(list(string), ["100.100.0.0/16"])
    environment     = optional(map(string), {})
    # Another word than before starts every server anew, as after a changed secret.
    restarted = optional(string, "")
  })
  default     = null
  description = "For runs_on = serverless."

  validation {
    condition     = (var.serverless != null) == (var.runs_on == "serverless")
    error_message = "serverless: said with runs_on = serverless, and only then."
  }
  validation {
    condition     = var.serverless == null || contains(["closed", "none", "accept-without-walls"], try(var.serverless.reader, ""))
    error_message = "serverless.reader must say where documents of strangers are read: closed, none or accept-without-walls."
  }
  validation {
    condition     = var.serverless == null || try(length(var.serverless.hosts) > 0 && length(var.serverless.hosts) <= 100, false)
    error_message = "serverless.hosts: every tenant's host and the consoleHost of the settings, up to 100."
  }
  validation {
    condition     = var.serverless == null || try(var.serverless.model_provider != "mock" && var.serverless.model_provider != "", false)
    error_message = "serverless.model_provider must name a provider of model-routes.json; mock answers without a model."
  }
  validation {
    condition     = var.serverless == null || try(var.serverless.edge.min >= 1 && var.serverless.edge.max >= var.serverless.edge.min && var.serverless.workers >= 1, false)
    error_message = "serverless: at least one instance of edge and one worker always run, and max is not below min."
  }
  validation {
    condition     = var.serverless == null || try(alltrue([for name in keys(var.serverless.environment) : can(regex("^(LIMIT_[A-Z_]{1,60}|LOG_LEVEL|REGION|START_TIMEOUT_MS|STORE_POOL_SIZE|TELEMETRY_(ENDPOINT|EXPORTER|HEADERS_REF|SAMPLE_RATIO|SERVICE_NAME))$", name))]), false)
    error_message = "serverless.environment takes limits and a few other settings of the kernel guide, and nothing the module says itself."
  }
  validation {
    condition     = var.serverless == null || try(alltrue([for name in var.serverless.more_secrets : can(regex("^[a-z][a-z0-9-]{0,40}$", name)) && !contains(["admin-password", "owner-password", "service-password", "signing-key", "wrapping-key", "api-key-pepper", "database-url", "pgpassword"], name)]), false)
    error_message = "serverless.more_secrets: names of lowercase letters, digits and hyphens, and none the module has itself."
  }
  validation {
    condition     = var.serverless == null || try(!contains(var.serverless.trusted_proxies, "none") && !anytrue([for range in var.serverless.trusted_proxies : endswith(range, "/0")]), false)
    error_message = "serverless.trusted_proxies: addresses or ranges, and never everybody."
  }
}

variable "cluster" {
  type = object({
    kubeconfig = string
    context    = string
    namespace  = optional(string, "ameen")
    # The chart of a release: its directory, or the file of it. And your values, as in the guide Deploy.
    chart  = string
    values = string
    # The public keys of the release.
    pack_keys = string
    # The network of the cluster, and an empty subnet in it that is delegated to Microsoft.DBforPostgreSQL/flexibleServers.
    network       = string
    subnet        = string
    subnet_prefix = string
  })
  default     = null
  description = "For runs_on = cluster: a cluster that is there."

  validation {
    condition     = (var.cluster != null) == (var.runs_on == "cluster")
    error_message = "cluster: said with runs_on = cluster, and only then."
  }
}
