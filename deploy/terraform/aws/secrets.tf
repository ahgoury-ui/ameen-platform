# Places without a value. The owner puts one into each, by the commands of the guide, and neither this module nor its state ever has it.
resource "aws_secretsmanager_secret" "this" {
  for_each = local.secrets
  name     = "${var.name}/${each.key}"
  # So long it can be brought back after it was removed, and so long its name is taken.
  recovery_window_in_days = 30
}
