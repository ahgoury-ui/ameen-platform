output "address" {
  description = "Where the names of your hosts must lead (CNAME)."
  value       = local.serverless ? "${var.name}-edge.${azurerm_container_app_environment.this[0].default_domain}" : null
}

output "address_proof" {
  description = "The word that proves that a host is yours (TXT asuid.<host>)."
  value       = local.serverless ? nonsensitive(azurerm_container_app_environment.this[0].custom_domain_verification_id) : null
}

output "key_vault" {
  description = "The vault of the secrets."
  value       = azurerm_key_vault.this.name
}

output "secrets" {
  description = "The names of the secrets that the vault waits for."
  value       = sort(tolist(local.secrets))
}

output "database_instance" {
  description = "The name of the server."
  value       = azurerm_postgresql_flexible_server.this.name
}

output "database_address" {
  description = "Where the database is, for the addresses in a cluster. Another server has another one."
  value       = azurerm_postgresql_flexible_server.this.fqdn
}

output "database_url" {
  description = "How each role reaches the database. No password is in it."
  value       = local.database_url
}

output "chart_values" {
  description = "What the module says to the chart beside your values."
  value       = local.chart_values
}
