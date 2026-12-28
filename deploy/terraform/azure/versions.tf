terraform {
  # Write-only values, and tests that stand in for the provider.
  required_version = ">= 1.11"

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
  # The guide names the four that somebody registers once.
  resource_provider_registrations = "none"

  features {}
}

# Used with runs_on = "cluster" alone. The credentials stay in your kubeconfig and come into no state.
provider "helm" {
  kubernetes = {
    config_path    = try(var.cluster.kubeconfig, null)
    config_context = try(var.cluster.context, null)
  }
}
