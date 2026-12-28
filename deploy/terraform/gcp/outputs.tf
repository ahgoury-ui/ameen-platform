output "address" {
  description = "Where the names of your hosts must lead (A)."
  value       = one(google_compute_global_address.front[*].address)
}

output "secrets" {
  description = "The places in Secret Manager that wait for a value of yours."
  value       = { for name, one in google_secret_manager_secret.this : name => one.secret_id }
}

output "database_instance" {
  description = "The name of the instance."
  value       = google_sql_database_instance.this.name
}

output "database_address" {
  description = "Where the database is, for the addresses in a cluster. It stays when another instance takes the place of the first."
  value       = google_compute_address.database.address
}

output "database_url" {
  description = "How each role reaches the database. No password is in it."
  value       = local.database_url
}

output "database_authority" {
  description = "The certificate that the database is checked against. It is public."
  value       = local.database_authority
}

output "chart_values" {
  description = "What the module says to the chart beside your values."
  value       = local.chart_values
}
