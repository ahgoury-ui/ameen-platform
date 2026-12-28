{{- define "ameen.name" -}}{{ .Release.Name | trunc 40 | trimSuffix "-" }}{{- end -}}
{{- define "ameen.image" -}}
{{ .Values.image.name }}{{ if .Values.image.digest }}@{{ .Values.image.digest }}{{ else }}:{{ .Values.image.acceptTag }}{{ end }}
{{- end -}}

{{/* Which pods: the same words in every selector. Takes (list . component). */}}
{{- define "ameen.selector" -}}
app.kubernetes.io/name: ameen
app.kubernetes.io/instance: {{ (index . 0).Release.Name }}
app.kubernetes.io/component: {{ index . 1 }}
{{- end -}}
{{- define "ameen.labels" -}}
{{ include "ameen.selector" . }}
app.kubernetes.io/managed-by: {{ (index . 0).Release.Service }}
helm.sh/chart: {{ (index . 0).Chart.Name }}-{{ (index . 0).Chart.Version }}
{{- end -}}

{{/* Of every pod. OpenShift gives the user itself and refuses one that is named; it is of group 0 there as well.
Takes (list . "writes") where the pod writes into a volume, which then belongs to its group. */}}
{{- define "ameen.pod" -}}
{{- $ := index . 0 -}}
automountServiceAccountToken: false
enableServiceLinks: false
# A question for a name can be lost on its way, and is asked again after five seconds by default. Five times one second:
# an answer that is late counts as long as anybody asks, so a DNS that needs seconds is still heard (decision 0108).
dnsConfig: { options: [{ name: timeout, value: "1" }, { name: attempts, value: "5" }] }
securityContext:
  runAsNonRoot: true
  {{- if ne $.Values.platform "openshift" }}
  runAsUser: 65532
  runAsGroup: 0
  {{- if index . 1 }}
  fsGroup: 65532
  fsGroupChangePolicy: OnRootMismatch
  {{- end }}
  {{- end }}
  seccompProfile: { type: RuntimeDefault }
{{- with $.Values.image.pullSecrets }}
imagePullSecrets:
  {{- range . }}
  - name: {{ . }}
  {{- end }}
{{- end }}
{{- end -}}

{{/* Of every container. */}}
{{- define "ameen.walls" -}}
allowPrivilegeEscalation: false
capabilities: { drop: [ALL] }
readOnlyRootFilesystem: true
{{- end -}}

{{/* The certificates of the operator's own authority, for every program that speaks with others. */}}
{{- define "ameen.authority.variable" -}}
{{- if .Values.authority.configMap }}
- { name: NODE_EXTRA_CA_CERTS, value: /authority/ca.crt }
{{- end }}
{{- end -}}
{{- define "ameen.authority.mount" -}}
{{- if .Values.authority.configMap }}
- { name: authority, mountPath: /authority, readOnly: true }
{{- end }}
{{- end -}}
{{- define "ameen.authority.volume" -}}
{{- with .Values.authority }}{{ if .configMap }}
- name: authority
  configMap: { name: {{ .configMap }}, items: [{ key: {{ .key | quote }}, path: ca.crt }] }
{{- end }}{{ end }}
{{- end -}}

{{/* One file of an existing Secret. Takes (list secret file). */}}
{{- define "ameen.secret" -}}
- secret:
    name: {{ (index . 0).name }}
    items: [{ key: {{ (index . 0).key | quote }}, path: {{ index . 1 | quote }} }]
{{- end -}}

{{/* Reads what strangers wrote. It shares the network of the pod, and the kernel gives it no socket to it (decision 0103).
No probe: a command would run in here without the filter. */}}
{{- define "ameen.reader" -}}
- name: reader
  image: {{ include "ameen.image" . | quote }}
  restartPolicy: Always
  command: [/usr/bin/setpriv, --no-new-privs, --seccomp-filter, /usr/lib/ameen/no-network.bpf, /nodejs/bin/node, tools/serve-reader.mjs]
  env:
    - { name: READER_SOCKET, value: /run/ameen-reader/reader.sock }
    - { name: READER_AT_ONCE, value: {{ .Values.reader.atOnce | quote }} }
    - { name: LOG_LEVEL, value: {{ .Values.logLevel }} }
    {{- if .Values.reader.modelsClaim }}
    - { name: READER_MODELS, value: /models }
    {{- end }}
  securityContext:
    {{- include "ameen.walls" . | nindent 4 }}
    {{- if ne .Values.platform "openshift" }}
    runAsUser: 65533
    {{- end }}
  # As much asked for as it may have: Kubernetes gives such a container no swap.
  resources:
    requests: { cpu: {{ .Values.reader.cpu }}, memory: {{ .Values.reader.memory }} }
    limits: { memory: {{ .Values.reader.memory }} }
  volumeMounts:
    - { name: reader, mountPath: /run/ameen-reader }
    {{- if .Values.reader.modelsClaim }}
    - { name: models, mountPath: /models, readOnly: true }
    {{- end }}
{{- end -}}
