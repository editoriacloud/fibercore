{{/* Names and labels. */}}
{{- define "fibercore.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "fibercore.fullname" -}}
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

{{- define "fibercore.selectorLabels" -}}
app.kubernetes.io/name: {{ include "fibercore.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "fibercore.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "fibercore.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: fibercore
{{- end -}}

{{- define "fibercore.image" -}}
{{- printf "%s:%s" .Values.image.repository (default .Chart.AppVersion .Values.image.tag) -}}
{{- end -}}

{{/* The Secret the pods read: the user's, or the chart's. */}}
{{- define "fibercore.secretName" -}}
{{- default (printf "%s-secrets" (include "fibercore.fullname" .)) .Values.secrets.existingSecret -}}
{{- end -}}

{{/*
Secret entries as "ENV_NAME=key" lines: each becomes a file under
/var/run/secrets/fibercore and an ENV_NAME_FILE variable. Required ones
are checked here so a bad install fails at render time, not in a pod.
*/}}
{{- define "fibercore.secretEntries" -}}
{{- $s := .Values.secrets -}}
{{- if $s.existingSecret -}}
{{- if not $s.keys.databaseUrl }}{{ fail "secrets.keys.databaseUrl must name the DATABASE_URL key in secrets.existingSecret" }}{{ end -}}
{{- if not $s.keys.masterKey }}{{ fail "secrets.keys.masterKey must name the FC_MASTER_KEY key in secrets.existingSecret" }}{{ end }}
DATABASE_URL={{ $s.keys.databaseUrl }}
FC_MASTER_KEY={{ $s.keys.masterKey }}
{{- with $s.keys.masterKeyPrevious }}
FC_MASTER_KEY_PREVIOUS={{ . }}
{{- end }}
{{- with $s.keys.databaseSessionUrl }}
DATABASE_SESSION_URL={{ . }}
{{- end }}
{{- with $s.keys.metricsToken }}
FC_METRICS_TOKEN={{ . }}
{{- end }}
{{- range $env, $key := $s.keys.kms }}
{{ $env }}={{ $key }}
{{- end }}
{{- else -}}
{{- if not $s.databaseUrl }}{{ fail "set secrets.existingSecret, or secrets.databaseUrl and secrets.masterKey" }}{{ end -}}
{{- if not $s.masterKey }}{{ fail "secrets.masterKey is required (create one with: node server.js keygen); the chart never generates it" }}{{ end }}
DATABASE_URL=DATABASE_URL
FC_MASTER_KEY=FC_MASTER_KEY
{{- if $s.masterKeyPrevious }}
FC_MASTER_KEY_PREVIOUS=FC_MASTER_KEY_PREVIOUS
{{- end }}
{{- if $s.databaseSessionUrl }}
DATABASE_SESSION_URL=DATABASE_SESSION_URL
{{- end }}
{{- if $s.metricsToken }}
FC_METRICS_TOKEN=FC_METRICS_TOKEN
{{- end }}
{{- range $env, $_ := $s.kms }}
{{ $env }}={{ $env }}
{{- end }}
{{- end -}}
{{- end -}}

{{/* The pods' service account: created, named, or the namespace default. */}}
{{- define "fibercore.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}{{ default (printf "%s-fibercore" .Release.Name) .Values.serviceAccount.name }}{{- else -}}{{ default "default" .Values.serviceAccount.name }}{{- end -}}
{{- end -}}

{{/* Environment shared by every FiberCore container. */}}
{{- define "fibercore.commonEnv" -}}
- name: NODE_ENV
  value: production
- name: PORT
  value: "3000"
- name: FC_TIER
  value: {{ .Values.tier | quote }}
- name: FC_TRUST_PROXY
  value: {{ .Values.trustProxy | quote }}
- name: LOG_LEVEL
  value: {{ .Values.logLevel | quote }}
- name: FC_MIGRATE_ON_START
  value: {{ eq .Values.migrations.mode "start" | quote }}
{{- with .Values.publicUrl }}
- name: FC_PUBLIC_URL
  value: {{ . | quote }}
{{- end }}
{{- range $line := splitList "\n" (include "fibercore.secretEntries" .) }}
{{- if $line }}
- name: {{ (splitList "=" $line | first) }}_FILE
  value: /var/run/secrets/fibercore/{{ (splitList "=" $line | first) }}
{{- end }}
{{- end }}
{{- range $k, $v := .Values.env }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
{{- end -}}

{{/* The secret volume: only the entries in use, named by their variable. */}}
{{- define "fibercore.secretVolume" -}}
- name: secrets
  secret:
    secretName: {{ include "fibercore.secretName" . }}
    defaultMode: 0440   # group-readable: the pod's fsGroup owns the files
    items:
      {{- range $line := splitList "\n" (include "fibercore.secretEntries" .) }}
      {{- if $line }}
      - key: {{ (splitList "=" $line | last) }}
        path: {{ (splitList "=" $line | first) }}
      {{- end }}
      {{- end }}
{{- end -}}

{{- define "fibercore.secretChecksum" -}}
{{- if .Values.secrets.existingSecret -}}
{{- .Values.secrets.existingSecret | sha256sum -}}
{{- else -}}
{{- toJson .Values.secrets | sha256sum -}}
{{- end -}}
{{- end -}}
