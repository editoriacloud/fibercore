{{/* Names and labels (the core chart's conventions, FC-P10-010 D191). */}}
{{- define "collector.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "collector.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "collector.selectorLabels" -}}
app.kubernetes.io/name: {{ include "collector.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "collector.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "collector.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: fibercore
app.kubernetes.io/component: collector
{{- end -}}

{{- define "collector.secretName" -}}
{{- default (printf "%s-token" (include "collector.fullname" .)) .Values.token.existingSecret -}}
{{- end -}}

{{- define "collector.keySecretName" -}}
{{- default (printf "%s-key" (include "collector.fullname" .)) .Values.collectorKey.existingSecret -}}
{{- end -}}

{{/* True when the keys come from a Secret rather than the data volume. */}}
{{- define "collector.keyFromSecret" -}}
{{- if or .Values.collectorKey.existingSecret .Values.collectorKey.value }}true{{ end -}}
{{- end -}}

{{- define "collector.check" -}}
{{- if not .Values.coreUrl }}{{ fail "coreUrl is required: the core's address, e.g. https://noc.example.net" }}{{ end -}}
{{- if and (not .Values.token.existingSecret) (not .Values.token.value) }}{{ fail "set token.existingSecret, or token.value (the token shown when the collector was registered)" }}{{ end -}}
{{- if and (not (include "collector.keyFromSecret" .)) (not .Values.persistence.enabled) }}{{ fail "set collectorKey.existingSecret or collectorKey.value (from: node server.js collector-keygen), or keep persistence.enabled: the core pins the collector's key, and a new key at every restart would be refused" }}{{ end -}}
{{- end -}}
