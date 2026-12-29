{{/* Something when a peer of a NetworkPolicy is every pod of the cluster or most of the internet. A podSelector alone is this namespace. */}}
{{- define "ameen.everybody" -}}
{{- if hasKey . "ipBlock" -}}
  {{- $cidr := .ipBlock.cidr -}}
  {{- if lt (int (splitList "/" $cidr | last)) (ternary 7 8 (contains ":" $cidr)) }}yes{{ end -}}
{{- else if hasKey . "namespaceSelector" -}}
  {{- $named := not (empty .namespaceSelector.matchLabels) -}}
  {{- range .namespaceSelector.matchExpressions }}{{ if eq .operator "In" }}{{ $named = true }}{{ end }}{{ end -}}
  {{- if not $named }}yes{{ end -}}
{{- end -}}
{{- end -}}

{{/* Something when a host is inside: a name without a dot or with an ending of clusters and private networks, or an address that the way out of network.internet leaves out. */}}
{{- define "ameen.inside" -}}
{{- $host := lower . | trimSuffix "." -}}
{{- if or (not (contains "." $host)) (regexMatch "\\.(svc|local|internal)$" $host) }}yes
{{- else if and (regexMatch "^[0-9.]+$" $host) (regexMatch "^(0|10|127|169\\.254|192\\.168|172\\.(1[6-9]|2[0-9]|3[01])|100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\\." $host) }}yes{{ end -}}
{{- end -}}

{{/* Why this chart, with these values, is not what runs. Takes (list . deployment), and the deployment is empty where there is none or no cluster was asked. */}}
{{- define "ameen.same" -}}
{{- $image := include "ameen.image" (index . 0) -}}{{- $running := "nothing" -}}
{{- $deployment := index . 1 -}}
{{- if $deployment }}{{ range $deployment.spec.template.spec.containers }}{{ if eq .name "server" }}{{ $running = .image }}{{ end }}{{ end }}{{ end -}}
{{- if ne $running $image }}sameRelease: {{ $running }} runs, and this would bring {{ $image }}. Go into the directory of the release that runs{{ end -}}
{{- end -}}

{{/* What the schema cannot say. Everything that is missing is named at once, and nothing is rendered. */}}
{{- define "ameen.check" -}}
{{- $v := .Values -}}
{{- $p := list -}}
{{- if not $v.image.name }}{{ $p = append $p "image.name must name the image of the release" }}{{ end -}}
{{- if eq (empty $v.image.digest) (empty $v.image.acceptTag) }}{{ $p = append $p "image.digest must say which image it is (or image.acceptTag, for a trial, and not both)" }}{{ end -}}
{{- if not $v.reader.mode }}{{ $p = append $p "reader.mode must say where documents of strangers are read: closed, none or accept-without-walls" }}{{ end -}}
{{- range $what, $one := pick $v.secrets "database" "databaseOwner" "signingKey" "wrappingKey" "apiKeyPepper" }}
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
{{- $files := list "service-url" "signing-key" "wrapping-key" "api-key-pepper" -}}
{{- if $v.telemetry.headers.name }}{{ $files = append $files "collector-headers" }}{{ end -}}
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
{{- $also := list }}{{ range $v.network.alsoTo }}{{ $also = concat $also .to }}{{ end -}}
{{- range $where, $peers := dict "ingressFrom" $v.network.ingressFrom "database.to" $v.network.database.to "dns.to" $v.network.dns.to "alsoTo" $also "collector.to" $v.network.collector.to }}
  {{- range $peers }}
    {{- if empty . }}{{ $p = append $p (printf "network.%s: an empty peer would be everybody" $where) }}
    {{- else if and (include "ameen.everybody" .) (not (has $where $v.network.acceptEverybody)) }}{{ $p = append $p (printf "network.%s names everybody: a namespaceSelector without a matchLabels or an In, or more than a /8 (IPv6: /7). Say who it is, or put %s into network.acceptEverybody" $where $where) }}{{ end -}}
  {{- end -}}
{{- end -}}
{{- with $v.telemetry }}
  {{- $public := regexMatch "^https://[^/:]+(:443)?(/|$)" .endpoint | and (not (include "ameen.inside" (regexReplaceAll "^https?://|[:/].*$" .endpoint ""))) -}}
  {{- if and .endpoint (not $v.network.collector.to) (not (and $public $v.network.internet)) }}{{ $p = append $p "network.collector.to must say where the collector is: the way out of network.internet leads to public addresses at port 443 alone" }}{{ end -}}
  {{- if and (not .endpoint) $v.network.collector.to }}{{ $p = append $p "network.collector.to is for telemetry.endpoint, which names no collector" }}{{ end -}}
  {{- if and (not .endpoint) .headers.name }}{{ $p = append $p "telemetry.headers is for telemetry.endpoint, which names no collector" }}{{ end -}}
  {{- if and .headers.name (hasPrefix "http://" .endpoint) }}{{ $p = append $p "telemetry.headers needs an https telemetry.endpoint: the credential would be sent in the clear" }}{{ end -}}
{{- end -}}
{{- if not $v.network.database.to }}{{ $p = append $p "network.database.to must say where the database is" }}{{ end -}}
{{- if and (ne $v.server.autoscaling.mode "off") (lt (int $v.server.autoscaling.max) (int $v.server.replicas)) }}{{ $p = append $p "server.autoscaling.max is less than server.replicas" }}{{ end -}}
{{- if and $v.reader.modelsClaim (ne $v.reader.mode "closed") }}{{ $p = append $p "reader.modelsClaim is for reader.mode closed: nobody else would use it" }}{{ end -}}
{{- if and $v.restore.file (not $v.stopped) }}{{ $p = append $p "restore.file needs stopped: a server would write into what is being restored" }}{{ end -}}
{{- if and (or $v.restore.file $v.backup.helper) (not $v.backup.enabled) }}{{ $p = append $p (printf "%s needs backup.enabled: it uses the volume of the backups" (ternary "restore.file" "backup.helper" (not (empty $v.restore.file)))) }}{{ end -}}
{{- with index (default dict .Chart.Annotations) "ameen/image-digest" }}
  {{- if ne $v.image.digest . }}{{ $p = append $p (printf "image: your values name another image than this chart, which is for %s. Take image.digest and image.acceptTag out of them; image.name alone may be a registry of yours" .) }}{{ end -}}
{{- end -}}
{{- if and $v.standby (not $v.front.name) }}{{ $p = append $p "standby: a release waits beside another only where a third is the way in (front.name)" }}{{ end -}}
{{- if and $v.standby (or $v.restore.file $v.backup.helper) }}{{ $p = append $p "standby: the backups belong to the release that serves" }}{{ end -}}
{{- if and $v.front.name (eq $v.front.name .Release.Name) (not $v.front.to) }}{{ $p = append $p "front.to must say to which release this one leads" }}{{ end -}}
{{- if $v.front.to }}
  {{- if ne $v.front.name .Release.Name }}{{ $p = append $p (printf "front.to is for the release that is the front (front.name: %s), and this is %s" (default "none is named" $v.front.name) .Release.Name) }}{{ end -}}
  {{- if eq $v.front.to .Release.Name }}{{ $p = append $p "front.to must name another release: this one has no pods" }}{{ end -}}
  {{- if or $v.standby $v.stopped $v.restore.file $v.backup.helper }}{{ $p = append $p "front.to makes only the way in: standby, stopped, restore.file and backup.helper are for the releases with the pods" }}{{ end -}}
{{- end -}}
{{- if $v.sameRelease }}
  {{- with include "ameen.same" (list . (lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-server" (include "ameen.name" .)))) }}{{ $p = append $p . }}{{ end -}}
{{- end -}}
{{- if $p }}{{ fail (printf "\nthe chart is not rendered:\n- %s\n" (join "\n- " (uniq $p))) }}{{ end -}}
{{- end -}}
