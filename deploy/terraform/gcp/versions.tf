terraform {
  # A protection from removal that a variable can take away, write-only values, and tests that stand in for the provider.
  required_version = ">= 1.12"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
  }
}

provider "google" {
  project = var.project
  region  = var.region
}

# Used with runs_on = "cluster" alone. The credentials stay in your kubeconfig and come into no state.
provider "helm" {
  kubernetes = {
    config_path    = try(var.cluster.kubeconfig, null)
    config_context = try(var.cluster.context, null)
  }
}
