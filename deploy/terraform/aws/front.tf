# The one way in: a load balancer, over TLS, for the paths of customers and staff. Everything else is answered by it with 404.
resource "aws_lb" "front" {
  count                      = local.serverless ? 1 : 0
  name                       = var.name
  load_balancer_type         = "application"
  internal                   = false
  subnets                    = [for one in aws_subnet.public : one.id]
  security_groups            = [aws_security_group.front[0].id]
  idle_timeout               = local.idle_seconds
  drop_invalid_header_fields = true
  # The platform tells tenants apart by the host, and customers by the last address of X-Forwarded-For.
  preserve_host_header       = true
  xff_header_processing_mode = "append"

  depends_on = [aws_route.public]
}

resource "aws_lb_target_group" "edge" {
  count       = local.serverless ? 1 : 0
  name        = "${var.name}-edge"
  vpc_id      = aws_vpc.own[0].id
  target_type = "ip"
  protocol    = "HTTP"
  port        = 8080
  # A task that goes gets no new requests, and its turns, a minute at most, are finished before it is told to stop.
  deregistration_delay = 65

  health_check {
    path                = "/readyz"
    matcher             = "200"
    interval            = 10
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

resource "aws_lb_listener" "front" {
  count             = local.serverless ? 1 : 0
  load_balancer_arn = aws_lb.front[0].arn
  port              = 443
  protocol          = "HTTPS"
  # TLS 1.2 and 1.3 with the ciphers of ELBSecurityPolicy-TLS13-1-2-2021-06, and the hybrid groups in front of the others: a client
  # that offers X25519MLKEM768 over TLS 1.3 gets it. Policies without PQ in their name do not offer it (docs/guides/edge.md).
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-PQ-2025-09"
  certificate_arn   = var.serverless.certificate_arn

  default_action {
    type = "fixed-response"

    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}

locals {
  # A rule takes five values: one host and four paths.
  let_in = local.serverless ? { for one in setproduct(var.serverless.hosts, [["/v1/*", "/widget", "/widget/*", "/widget.js"], ["/admin", "/admin/*", "/openapi.json"]]) : "${one[0]} ${one[1][0]}" => { host = one[0], paths = one[1] } } : {}
}

resource "aws_lb_listener_rule" "platform" {
  # No two take the same request, so their order is AWS's to say. With numbers of ours, a host that is taken away would move the others onto numbers still in use.
  for_each     = local.let_in
  listener_arn = aws_lb_listener.front[0].arn

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.edge[0].arn
  }
  condition {
    host_header {
      values = [each.value.host]
    }
  }
  condition {
    path_pattern {
      values = each.value.paths
    }
  }
}
