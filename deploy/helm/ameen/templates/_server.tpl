{{/* The pods of one role. Takes (list . component role load). */}}
{{- define "ameen.server" -}}
{{- $ := index . 0 -}}{{- $component := index . 1 -}}{{- $role := index . 2 -}}{{- $load := index . 3 -}}
{{- $closed := eq $.Values.reader.mode "closed" -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "ameen.name" $ }}-{{ $component }}
  labels: {{- include "ameen.labels" (list $ $component) | nindent 4 }}
spec:
  {{- if not (and (eq $component "server") (include "ameen.scales" $)) }}
  replicas: {{ ternary 0 $load.replicas $.Values.stopped }}
  {{- else if $.Values.front.name }}
  {{- /* A colour that is new has no autoscaler, which would give it more than one. One that runs keeps the number it has: that is for the autoscaler of the front (decision 0106). */}}
  {{- $runs := lookup "apps/v1" "Deployment" $.Release.Namespace (printf "%s-server" (include "ameen.name" $)) }}
  replicas: {{ dig "spec" "replicas" 0 $runs | default $load.replicas }}
  {{- end }}
  # A new pod is ready before an old one goes.
  strategy: { type: RollingUpdate, rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }
  selector:
    matchLabels: {{- include "ameen.selector" (list $ $component) | nindent 6 }}
  template:
    metadata:
      labels: {{- include "ameen.labels" (list $ $component) | nindent 8 }}
      annotations:
        ameen/config: {{ include "ameen.config" $ | sha256sum }}
    spec:
      {{- include "ameen.pod" (list $ "") | nindent 6 }}
      serviceAccountName: {{ include "ameen.name" $ }}
      # The pause before the stop, the time for turns under way, and what follows it.
      terminationGracePeriodSeconds: 75
      topologySpreadConstraints:
        {{- range list "kubernetes.io/hostname" "topology.kubernetes.io/zone" }}
        - maxSkew: 1
          topologyKey: {{ . }}
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels: {{- include "ameen.selector" (list $ $component) | nindent 14 }}
          matchLabelKeys: [pod-template-hash]
        {{- end }}
      {{- if $closed }}
      initContainers:
        {{- include "ameen.reader" $ | nindent 8 }}
      {{- end }}
      containers:
        - name: server
          image: {{ include "ameen.image" $ | quote }}
          env: {{- include "ameen.environment" (list $ $role) | nindent 12 }}
          ports: [{ name: http, containerPort: 8080 }]
          securityContext: {{- include "ameen.walls" $ | nindent 12 }}
          resources:
            requests: { cpu: {{ $load.cpu }}, memory: {{ $load.memory }} }
            limits: { memory: {{ $load.memory }} }
          startupProbe: { httpGet: { path: /livez, port: http }, periodSeconds: 2, failureThreshold: 75, timeoutSeconds: 5 }
          livenessProbe: { httpGet: { path: /livez, port: http }, periodSeconds: 10, failureThreshold: 6, timeoutSeconds: 5 }
          readinessProbe: { httpGet: { path: /readyz, port: http }, periodSeconds: 5, failureThreshold: 2, timeoutSeconds: 5 }
          # Whoever sends requests here needs a moment to hear that this pod is going. It serves them meanwhile.
          lifecycle: { preStop: { sleep: { seconds: 8 } } }
          volumeMounts:
            - { name: config, mountPath: /config, readOnly: true }
            - { name: secrets, mountPath: /run/secrets/ameen, readOnly: true }
            {{- include "ameen.authority.mount" $ | nindent 12 }}
            {{- if $closed }}
            - { name: reader, mountPath: /run/ameen-reader, readOnly: true }
            {{- end }}
      volumes:
        {{- include "ameen.authority.volume" $ | nindent 8 }}
        - name: config
          configMap: { name: {{ include "ameen.name" $ }} }
        - name: secrets
          projected:
            defaultMode: 0440
            sources:
              {{- include "ameen.secret" (list $.Values.secrets.database "service-url") | nindent 14 }}
              {{- include "ameen.secret" (list $.Values.secrets.signingKey "signing-key") | nindent 14 }}
              {{- include "ameen.secret" (list $.Values.secrets.wrappingKey "wrapping-key") | nindent 14 }}
              {{- include "ameen.secret" (list $.Values.secrets.apiKeyPepper "api-key-pepper") | nindent 14 }}
              {{- if $.Values.telemetry.headers.name }}
              {{- include "ameen.secret" (list $.Values.telemetry.headers "collector-headers") | nindent 14 }}
              {{- end }}
              {{- range $.Values.secrets.more }}
              {{- include "ameen.secret" (list . .as) | nindent 14 }}
              {{- end }}
        {{- if $closed }}
        - name: reader
          emptyDir: { medium: Memory, sizeLimit: 1Mi }
        {{- if $.Values.reader.modelsClaim }}
        - name: models
          persistentVolumeClaim: { claimName: {{ $.Values.reader.modelsClaim }}, readOnly: true }
        {{- end }}
        {{- end }}
{{- end -}}

{{/* Takes (list . role). */}}
{{- define "ameen.environment" -}}
{{- $ := index . 0 -}}
- { name: APP_ENV, value: production }
- { name: ROLE, value: {{ index . 1 }} }
- { name: STORE, value: postgres }
- { name: STORE_URL_REF, value: "file:service-url" }
- { name: SECRETS_DIR, value: /run/secrets/ameen }
- { name: SIGNING_KEY_REF, value: "file:signing-key" }
- { name: WRAPPING_KEY_REF, value: "file:wrapping-key" }
- { name: SETTINGS_PATH, value: /config/settings.json }
- { name: MODEL_PROVIDER, value: {{ $.Values.model.provider | quote }} }
- { name: MODEL_ROUTES, value: /config/model-routes.json }
- { name: MODEL_FIRST_START, value: {{ $.Values.model.firstStart }} }
- { name: PACKS_TRUSTED_KEYS, value: /config/pack-keys.json }
- { name: TRUSTED_PROXIES, value: {{ join "," $.Values.trustedProxies | quote }} }
- { name: SHUTDOWN_GRACE_MS, value: "25000" }
- { name: LOG_LEVEL, value: {{ $.Values.logLevel }} }
{{- include "ameen.authority.variable" $ }}
{{- if $.Values.telemetry.endpoint }}
- { name: TELEMETRY_EXPORTER, value: otlp }
- { name: TELEMETRY_ENDPOINT, value: {{ $.Values.telemetry.endpoint | quote }} }
{{- /* Without an exponent, which the server does not read. */}}
- { name: TELEMETRY_SAMPLE_RATIO, value: {{ printf "%.6f" (float64 $.Values.telemetry.sampleRatio) | quote }} }
{{- if $.Values.telemetry.headers.name }}
- { name: TELEMETRY_HEADERS_REF, value: "file:collector-headers" }
{{- end }}
{{- end }}
{{- range $name, $value := $.Values.environment }}
- { name: {{ $name }}, value: {{ $value | quote }} }
{{- end }}
{{- if eq $.Values.reader.mode "accept-without-walls" }}
- { name: READ_WITHOUT_WALLS, value: accept }
{{- else }}
{{- /* With "none" nobody listens there, and the server reads nothing by itself instead. */}}
- { name: READER_SOCKET, value: /run/ameen-reader/reader.sock }
{{- end }}
{{- end -}}

{{- define "ameen.config" -}}
settings.json: {{ toJson .Values.settings | quote }}
model-routes.json: {{ toJson .Values.modelRoutes | quote }}
pack-keys.json: {{ .Values.packKeys | quote }}
{{- end -}}

{{/* Whether the number of pods follows the load. */}}
{{- define "ameen.scales" -}}
{{- $mode := .Values.server.autoscaling.mode -}}
{{- if .Values.stopped }}{{ else if or (eq $mode "on") (and (eq $mode "auto") (.Capabilities.APIVersions.Has "metrics.k8s.io/v1beta1")) }}yes{{ end -}}
{{- end -}}
