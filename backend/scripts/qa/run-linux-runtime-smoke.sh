#!/usr/bin/env bash
set -euo pipefail

image=${1:?Specify an already-built PRAVIA runtime image}
postgres_image=${PRAVIA_QA_POSTGRES_IMAGE:-postgres:16}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
nonce=$(openssl rand -hex 8)
network="pravia-qa-${nonce}"
postgres="${network}-db"
api="${network}-api"
pg_secret=$(openssl rand -hex 24)

cleanup() {
  docker rm --force "$api" "$postgres" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$network" >/dev/null
docker run --detach --name "$postgres" --network "$network" --network-alias pg \
  -e "POSTGRES_PASSWORD=$pg_secret" -e POSTGRES_USER=pravia_qa -e POSTGRES_DB=pravia_qa \
  "$postgres_image" >/dev/null
for attempt in {1..40}; do
  if docker exec "$postgres" pg_isready -h 127.0.0.1 -U pravia_qa -d pravia_qa >/dev/null 2>&1; then break; fi
  if [[ $attempt == 40 ]]; then echo 'FAIL PostgreSQL no inició' >&2; exit 1; fi
  sleep 1
done

db_url="postgresql://pravia_qa:${pg_secret}@pg:5432/pravia_qa?schema=pravia_os"
docker run --detach --name "$api" --network "$network" \
  -e PRAVIA_DATABASE_MODE=local -e "LOCAL_DATABASE_URL=$db_url" -e "LOCAL_DIRECT_URL=$db_url" \
  -e STORAGE_MODE=local -e LOCAL_STORAGE_PATH=/data/pravia-storage \
  -e "LOCAL_STORAGE_SIGNING_SECRET=$(openssl rand -hex 32)" -e "AUTH_JWT_SECRET=$(openssl rand -hex 32)" \
  -e CORS_ALLOWED_ORIGINS=https://pravia-qa.invalid -e AI_EXTERNAL_ENABLED=false \
  "$image" >/dev/null
for attempt in {1..45}; do
  if docker exec "$api" wget -qO /dev/null http://127.0.0.1:3001/health 2>/dev/null; then break; fi
  if [[ $attempt == 45 ]]; then docker logs --tail 35 "$api" >&2; echo 'FAIL API no inició en el contenedor' >&2; exit 1; fi
  sleep 1
done
docker exec -i "$api" node < "$script_dir/linux-runtime-probes.cjs"
