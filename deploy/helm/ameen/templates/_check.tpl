{{/* What the schema cannot say. Everything that is missing is named at once, and nothing is rendered. */}}
{{- define "ameen.check" -}}
{{- $v := .Values -}}
{{- $p := list -}}
{{- if not $v.image.name }}{{ $p = append $p "image.name must name the image of the release" }}{{ end -}}
{{- if eq (empty $v.image.digest) (empty $v.image.acceptTag) }}{{ $p = append $p "image.digest must say which image it is (or image.acceptTag, for a trial, and not both)" }}{{ end -}}
{{- if not $v.reader.mode }}{{ $p = append $p "reader.mode must say where documents of strangers are read: closed, none or accept-without-walls" }}{{ end -}}
{{- range $what, $one := pick $v.secrets "database" "databaseOwner" "signingKey" "apiKeyPepper" }}
  {{- if not $one.name }}{{ $p = append $p (printf "secrets.%s.name must name an existing Secret" $what) }}{{ end -}}
{{- end -}}
{{- if $v.backup.enabled }}
  {{- if not $v.backup.claim }}{{ $p = append $p "backup.claim must name an existing volume claim" }}{{ end -}}
  {{- range $what, $one := pick $v.backup "database" "encryptionKey" }}
    {{- if not $one.name }}{{ $p = append $p (printf "backup.%s.name must name an existing Secret" $what) }}{{ end -}}
  {{- end -}}
{{- end -}}
{{- if not $v.model.provider }}{{ $p = append $p "model.provider must name a provider of modelRoutes" }}
{{- else if eq $v.model.provider "mock" }}{{ $p = append $p "model.provider: mock answers without a model" }}
{{- else if not (hasKey (default dict $v.modelRoutes.providers) $v.model.provider) }}{{ $p = append $p (printf "modelRoutes has no provider %s" $v.model.provider) }}{{ end -}}
{{- if not $v.settings }}{{ $p = append $p "settings must hold the settings of the operator" }}{{ end -}}
{{- if not $v.packKeys }}{{ $p = append $p "packKeys must hold the public keys of the release (--set-file packKeys=pack-keys.json)" }}
{{- else if hasKey (fromJson $v.packKeys) "Error" }}{{ $p = append $p "packKeys is not JSON" }}{{ end -}}
{{- /* A reference to a file that nobody mounts would be found out by the first customer. */ -}}
{{- $files := list "service-url" "signing-key" "api-key-pepper" -}}
{{- range $v.secrets.more }}{{ if has .as $files }}{{ $p = append $p (printf "secrets.more gives two files the name %s" .as) }}{{ end }}{{ $files = append $files .as }}{{ end -}}
{{- range regexFindAll "\"file:[^\"]*\"" (printf "%s%s" (toJson $v.settings) (toJson $v.modelRoutes)) -1 | uniq }}
  {{- $file := . | trimAll "\"" | trimPrefix "file:" -}}
  {{- if not (has $file $files) }}{{ $p = append $p (printf "file:%s is named by the settings or the routes, and secrets.more has no Secret for it" $file) }}{{ end -}}
{{- end -}}
{{- if not $v.trustedProxies }}{{ $p = append $p "trustedProxies must list the addresses of what stands in front, or none" }}{{ end -}}
{{- range $v.trustedProxies }}{{ if and (eq . "none") (gt (len $v.trustedProxies) 1) }}{{ $p = append $p "trustedProxies says none and names proxies" }}{{ end }}{{ end -}}
{{- if not $v.expose.kind }}{{ $p = append $p "expose.kind must say who has the certificates: ingress, route or tls-elsewhere" }}{{ end -}}
{{- if and (has $v.expose.kind (list "ingress" "route")) (not $v.expose.hosts) }}{{ $p = append $p "expose.hosts must list the hosts" }}{{ end -}}
{{- if and (eq $v.expose.kind "ingress") (not $v.expose.ingress.tlsSecret) }}{{ $p = append $p "expose.ingress.tlsSecret must name the Secret with the certificate: without one the console and the customers would speak in the clear" }}{{ end -}}
{{- if not $v.network.ingressFrom }}{{ $p = append $p "network.ingressFrom must say who may open connections to the server" }}{{ end -}}
{{- range concat $v.network.ingressFrom $v.network.database.to }}{{ if empty . }}{{ $p = append $p "network: an empty peer would be everybody" }}{{ end }}{{ end -}}
{{- if not $v.network.database.to }}{{ $p = append $p "network.database.to must say where the database is" }}{{ end -}}
{{- if and $v.server.autoscaling (lt (int $v.server.autoscaling.max) (int $v.server.replicas)) }}{{ $p = append $p "server.autoscaling.max is less than server.replicas" }}{{ end -}}
{{- if $p }}{{ fail (printf "\nthe chart is not rendered:\n- %s\n" (join "\n- " (uniq $p))) }}{{ end -}}
{{- end -}}
