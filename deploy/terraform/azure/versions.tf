terraform {
  # A protection from removal that a variable can take away, write-only values, and tests that stand in for the provider.
  required_version = ">= 1.12"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

provider "azurerm" {
  subscription_id = var.subscription
  # The guide names those that somebody registers once.
  resource_provider_registrations = "none"

  features {
    key_vault {
      # A new installation must not begin with the keys and passwords of one that was removed.
      recover_soft_deleted_key_vaults = false
    }
  }
}

# Used with runs_on = "cluster" alone. The credentials stay in your kubeconfig and come into no state.
provider "helm" {
  kubernetes = {
    config_path    = try(var.cluster.kubeconfig, null)
    config_context = try(var.cluster.context, null)
  }
}
