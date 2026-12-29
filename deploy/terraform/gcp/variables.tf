# What an operator must decide has no default. How to use it: docs/guides/clouds.md. Why it is so: docs/decisions/0109.

variable "project" {
  type        = string
  description = "The project everything is made in. It should hold nothing else: whoever may administer it reaches all of this."
}

variable "region" {
  type        = string
  description = "Where everything runs and every row is kept, such as europe-west3."
}

variable "name" {
  type        = string
  default     = "ameen"
  description = "What the names of everything made here begin with."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}[a-z0-9]$", var.name))
    error_message = "name: 3 to 20 lowercase letters, digits and hyphens, beginning with a letter."
  }
}

variable "runs_on" {
  type        = string
  description = "serverless: Cloud Run. cluster: our chart, in a cluster of yours."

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
    # Without a private registry of its own Cloud Run fetches from these alone (docs/decisions/0107).
    condition     = var.runs_on == "cluster" || alltrue([for one in [var.image, var.schema_image] : one == "" || can(regex("^(ghcr\\.io|docker\\.io|[a-z0-9-]+-docker\\.pkg\\.dev)/", one))])
    error_message = "image and schema_image: Cloud Run fetches from ghcr.io and docker.io, where everybody may, and from Artifact Registry (<region>-docker.pkg.dev)."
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
    tier         = optional(string, "db-custom-2-7680")
    disk_gb      = optional(number, 20)
    keep_backups = optional(number, 14)
    # Another name for the instance, as after a restore. Said for a new one, it makes a new one.
    instance = optional(string)
  })
  default     = {}
  description = "The size of Cloud SQL, and for how many days it can go back."
}

variable "accept_removal_of_the_database" {
  type        = bool
  default     = false
  description = "Takes the protection from the database. Only to remove everything."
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
    # Whose forwarded headers are believed beside the load balancer. See the guide: look at the address of a customer.
    trusted_proxies = optional(list(string), ["169.254.0.0/16"])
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
    condition     = var.serverless == null || try(length(var.serverless.hosts) > 0 && length(var.serverless.hosts) <= 15, false)
    error_message = "serverless.hosts: every tenant's host and the consoleHost of the settings, up to 15."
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
    condition     = var.serverless == null || try(alltrue([for name in keys(var.serverless.environment) : can(regex("^(KEEP_ALIVE_MS|LIMIT_[A-Z_]{1,60}|LOG_LEVEL|REGION|START_TIMEOUT_MS|STORE_POOL_SIZE|TELEMETRY_(ENDPOINT|EXPORTER|HEADERS_REF|SAMPLE_RATIO|SERVICE_NAME))$", name))]), false)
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
    # The network of the cluster and a subnet in it, where the database gets an address.
    network    = string
    subnetwork = string
  })
  default     = null
  description = "For runs_on = cluster: a cluster that is there."

  validation {
    condition     = (var.cluster != null) == (var.runs_on == "cluster")
    error_message = "cluster: said with runs_on = cluster, and only then."
  }
}
