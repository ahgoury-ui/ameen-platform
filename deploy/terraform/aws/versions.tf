terraform {
  # A protection from removal that a variable can take away, write-only values, and tests that stand in for the provider.
  required_version = ">= 1.12"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
  }
}

provider "aws" {
  region = var.region
  # What was signed in to by mistake is not where this goes.
  allowed_account_ids = [var.account]

  default_tags {
    tags = { ameen = var.name }
  }
}

# Used with runs_on = "cluster" alone. The credentials stay in your kubeconfig and come into no state.
provider "helm" {
  kubernetes = {
    config_path    = try(var.cluster.kubeconfig, null)
    config_context = try(var.cluster.context, null)
  }
}
