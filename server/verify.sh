#!/usr/bin/env bash
# FiberCore server verification (FC-P7-001 §16, FC-P8-001).
#   1. type-check, build the single-file artefact, unit tests
#   2. copy dist/ to an empty folder (no node_modules anywhere) and run the
#      end-to-end checks against a real PostgreSQL as a NON-superuser
#   3. if Docker is available: build the image, run the compose stack, probe it
#   4. if helm is available: lint both charts, validate them with kubeconform
#      (when installed), and run what the charts render (deploy/helm/verify-chart.mjs)
#
# Needs: Node 22+, and FC_VERIFY_ADMIN_URL (a role that may create databases
# and roles, e.g. postgres://postgres@/postgres via a local socket) or a local
# PostgreSQL reachable with `sudo -u postgres psql`. Set FC_VERIFY_DOCKER=0 to skip Docker,
# FC_VERIFY_HELM=0 to skip the charts (HELM=/path/to/helm if not on PATH), FC_VERIFY_PG_CLIENT= to build the image without the PostgreSQL client (no Alpine mirror).
set -euo pipefail
cd "$(dirname "$0")"
REPO_ROOT=$(cd .. && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

admin_psql() {
  if [[ -n "${FC_VERIFY_ADMIN_URL:-}" ]]; then psql -X -q "$FC_VERIFY_ADMIN_URL" "$@";
  elif [[ $(id -u) == 0 ]]; then su postgres -c "psql -X -q $(printf '%q ' "$@")";
  else sudo -u postgres psql -X -q "$@"; fi
}

echo "== 1. type-check, build, unit tests"
# The web UI first (apps/web): type-check, unit tests, static build into apps/web/dist, copied into dist/public.
npm run build --prefix "$REPO_ROOT/apps/web"
npm test --prefix "$REPO_ROOT/apps/web"
npx tsc -p .
node build.mjs

PW=$(node -e "console.log(require('crypto').randomBytes(12).toString('hex'))")
admin_psql -c "DROP DATABASE IF EXISTS fc_verify_unit" -c "DROP DATABASE IF EXISTS fc_verify_e2e" -c "DROP DATABASE IF EXISTS fc_verify_chart" -c "DROP ROLE IF EXISTS fc_verify"
admin_psql -c "CREATE ROLE fc_verify LOGIN PASSWORD '$PW' NOSUPERUSER NOCREATEDB NOCREATEROLE"
admin_psql -c "CREATE DATABASE fc_verify_unit OWNER fc_verify" -c "CREATE DATABASE fc_verify_e2e OWNER fc_verify"
FC_TEST_DATABASE_URL="postgres://fc_verify:$PW@localhost/fc_verify_unit" node --test --test-concurrency=1 "test/**/*.test.ts"

echo "== 2. end-to-end against the built artefact"
cp -r dist "$WORK/app"
if find "$WORK/app" -name '*.node' | grep -q .; then echo "native addon found in dist/"; exit 1; fi
echo "artefact: $(du -sh "$WORK/app" | cut -f1) on disk, server.js $(du -k "$WORK/app/server.js" | cut -f1) KiB, $(wc -l < "$WORK/app/BUNDLED_PACKAGES.txt") packages bundled, 0 native addons"
node verify/e2e.mjs "$WORK/app" "postgres://fc_verify:$PW@localhost/fc_verify_e2e"

if [[ "${FC_VERIFY_DOCKER:-1}" == 1 ]] && docker info >/dev/null 2>&1; then
  echo "== 3. container image and compose stack"
  build_args=()
  if [[ -n "${HTTPS_PROXY:-}" ]]; then  # sandbox / corporate proxy: reach it from the build and trust its CA
    build_args+=(--network host --build-arg "HTTPS_PROXY=$HTTPS_PROXY" --build-arg "https_proxy=$HTTPS_PROXY")
    [[ -n "${FC_VERIFY_EXTRA_CA:-}" ]] && build_args+=(--secret "id=extra_ca,src=$FC_VERIFY_EXTRA_CA")
  fi
  # FC_VERIFY_PG_CLIENT= (empty) builds without the PostgreSQL client, for networks without an Alpine mirror.
  [[ -n "${FC_VERIFY_PG_CLIENT+x}" ]] && build_args+=(--build-arg "PG_CLIENT=$FC_VERIFY_PG_CLIENT")
  docker build -q "${build_args[@]}" -f deploy/Dockerfile -t fibercore:verify "$REPO_ROOT" >/dev/null
  echo "image: $(docker image inspect fibercore:verify --format '{{.Size}}' | awk '{printf "%.0f MB", $1/1e6}'), user $(docker image inspect fibercore:verify --format '{{.Config.User}}')"
  docker run --rm fibercore:verify node server.js selftest | sed 's/^/  /'
  docker run --rm --entrypoint sh fibercore:verify -c 'pg_dump --version 2>/dev/null || echo "pg_dump not in image (built with PG_CLIENT empty)"' | sed 's/^/  /'
  if docker run --rm --entrypoint sh fibercore:verify -c 'command -v npm' >/dev/null; then echo "npm present in runtime image"; exit 1; fi
  export FC_IMAGE=fibercore:verify POSTGRES_PASSWORD=$PW FC_DB_PASSWORD=${PW}app FC_MASTER_KEY=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
  P="docker compose -p fcverify -f deploy/compose.yaml"
  $P up -d --quiet-pull
  ok=0; for i in $(seq 1 60); do
    st=$(docker inspect --format '{{.State.Health.Status}}' "$($P ps -q app)" 2>/dev/null || true)
    [[ "$st" == healthy ]] && { ok=1; break; }; sleep 2
  done
  curl -fsS "http://127.0.0.1:${FC_HTTP_PORT:-3000}/health/ready" && echo
  su_check=$($P exec -T db psql -U postgres -d fibercore -tAc "select rolsuper from pg_roles r join pg_stat_activity a on a.usename=r.rolname where a.application_name like 'fibercore-%' limit 1")
  [[ "$su_check" == f ]] || { echo "app is connected as a superuser (rolsuper=$su_check)"; exit 1; }
  echo "  app connects as a non-superuser (row-level security applies)"
  $P stop -t 40 app >/dev/null
  code=$(docker inspect --format '{{.State.ExitCode}}' "$($P ps -aq app)")
  $P logs app 2>/dev/null | grep -c '"applied migration"' | sed 's/^/  migrations applied in container: /'
  $P down -v >/dev/null
  [[ $ok == 1 && $code == 0 ]] || { echo "compose check failed (healthy=$ok exit=$code)"; exit 1; }
  echo "PASS compose: app healthy behind docker HEALTHCHECK, graceful stop exit 0"
else
  echo "== 3. skipped (Docker not available or FC_VERIFY_DOCKER=0)"
fi
HELM=${HELM:-helm}
if [[ "${FC_VERIFY_HELM:-1}" == 1 ]] && "$HELM" version >/dev/null 2>&1; then
  echo "== 4. Helm charts"
  "$HELM" lint deploy/helm/fibercore --set secrets.databaseUrl=postgres://x@db/x --set secrets.masterKey=x
  "$HELM" lint deploy/helm/fibercore-collector --set coreUrl=https://noc.example.net --set token.value=x
  if kubeconform -v >/dev/null 2>&1; then
    printf '{"k":1}' > "$WORK/collector-key.json"
    { "$HELM" template fc deploy/helm/fibercore --kube-version 1.29.0 --set secrets.existingSecret=s --set secrets.keys.metricsToken=m \
        --set ingress.enabled=true --set traps.enabled=true --set networkPolicy.enabled=true --set autoscaling.api.enabled=true --set serviceMonitor.enabled=true
      echo "---"
      "$HELM" template c deploy/helm/fibercore-collector --kube-version 1.29.0 --set coreUrl=https://noc.example.net --set token.existingSecret=t --set networkPolicy.enabled=true
      echo "---"
      "$HELM" template k deploy/helm/fibercore-collector --kube-version 1.29.0 --set coreUrl=https://noc.example.net --set token.value=t --set-file collectorKey.value="$WORK/collector-key.json"
    } | kubeconform -strict -summary -kubernetes-version 1.29.0 -schema-location default \
        -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
  else echo "  kubeconform not installed: schema validation skipped"; fi
  admin_psql -c "DROP DATABASE IF EXISTS fc_verify_chart" -c "CREATE DATABASE fc_verify_chart OWNER fc_verify"
  HELM="$HELM" node deploy/helm/verify-chart.mjs "$WORK/app" "postgres://fc_verify:$PW@localhost/fc_verify_chart"
  admin_psql -c "DROP DATABASE fc_verify_chart"
else
  echo "== 4. skipped (helm not available or FC_VERIFY_HELM=0)"
fi
admin_psql -c "DROP DATABASE fc_verify_unit" -c "DROP DATABASE fc_verify_e2e" -c "DROP ROLE fc_verify"
echo "== ALL CHECKS PASSED"
