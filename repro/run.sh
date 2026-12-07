#!/bin/sh
# Reproduces the RLS pitfalls: `sh repro/run.sh` from the repository root (or from anywhere).
#
# Needs Docker, Node.js 24+ and pnpm. Builds the package (the scripts import it by its name, as
# a consumer does), starts a throwaway PostgreSQL and PgBouncer in transaction mode in front of it,
# runs every repro/[0-9]*.mjs one after the other and removes the containers. Exits non-zero if any
# script failed: either its BEFORE side no longer reproduces or its AFTER side does not hold.
#
# REPRO_PG_IMAGE (default postgres:17.12-alpine) and REPRO_POOLER_IMAGE (default edoburu/pgbouncer
# with PgBouncer 1.26.1, pinned by digest) choose the images; the
# first line of the output prints the versions the run actually got. REPRO_SKIP_BUILD=1 skips
# `pnpm install` and `pnpm build` when the package is already built.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PG_IMAGE="${REPRO_PG_IMAGE:-postgres:17.12-alpine}"
POOLER_IMAGE="${REPRO_POOLER_IMAGE:-edoburu/pgbouncer@sha256:8638aa563607256d3c7440437534195f1066a92b68015d89ae9d6b935b444a6d}"
TAG="project-scope-repro-$$"
NET="${TAG}-net"
PG="${TAG}-pg"
POOLER="${TAG}-pgbouncer"
CONFIG="$(mktemp -d "${TMPDIR:-/tmp}/project-scope-repro-XXXXXX")"

cleanup() {
  docker rm -f -v "${PG}" "${POOLER}" >/dev/null 2>&1 || true
  docker network rm "${NET}" >/dev/null 2>&1 || true
  case "${CONFIG}" in
    "${TMPDIR:-/tmp}"/project-scope-repro-*) rm -rf "${CONFIG}" ;;
  esac
}
trap cleanup EXIT INT TERM

node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || {
  echo "Node.js 24 or newer is required, found $(node --version)" >&2
  exit 1
}
if [ "${REPRO_SKIP_BUILD:-0}" != "1" ]; then
  (cd "${ROOT}" && pnpm install --frozen-lockfile --prefer-offline >/dev/null && pnpm build >/dev/null)
fi

docker network create "${NET}" >/dev/null
docker run -d --name "${PG}" --network "${NET}" -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:0:5432 "${PG_IMAGE}" -c fsync=off >/dev/null
# Readiness is a query over TCP: the temporary initdb server answers on the unix socket and then restarts.
ready=0
for _ in $(seq 1 120); do
  if docker exec "${PG}" psql -h 127.0.0.1 -U postgres -d postgres -tAc 'select 1' 2>/dev/null | grep -q 1; then
    ready=1
    break
  fi
  sleep 0.5
done
[ "${ready}" = "1" ] || { echo "postgres did not start" >&2; exit 1; }

# PgBouncer in transaction mode with ONE server connection per database and role: neighbours share it
# in turn, which is what a busy production pooler does to session state. Role passwords are checked
# with auth_query under the stand superuser.
cat >"${CONFIG}/pgbouncer.ini" <<INI
[databases]
* = host=${PG} port=5432

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 5432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
auth_user = postgres
auth_query = SELECT usename, passwd FROM pg_shadow WHERE usename = \$1
pool_mode = transaction
default_pool_size = 1
max_client_conn = 100
ignore_startup_parameters = extra_float_digits
INI
echo '"postgres" "postgres"' >"${CONFIG}/userlist.txt"
# mktemp -d creates 0700; the pooler user in the container must read the bind mount on Linux.
chmod 755 "${CONFIG}"
chmod 644 "${CONFIG}/pgbouncer.ini" "${CONFIG}/userlist.txt"
docker run -d --name "${POOLER}" --network "${NET}" -v "${CONFIG}:/etc/pgbouncer:ro" \
  -p 127.0.0.1:0:5432 "${POOLER_IMAGE}" >/dev/null

port_of() { docker port "$1" 5432/tcp | head -1 | sed 's/.*://'; }
REPRO_PG_URL="postgres://postgres:postgres@127.0.0.1:$(port_of "${PG}")/postgres"
REPRO_POOLER_URL="postgres://postgres:postgres@127.0.0.1:$(port_of "${POOLER}")/postgres"
export REPRO_PG_URL REPRO_POOLER_URL

cd "${ROOT}"
ready=0
for _ in $(seq 1 60); do
  if node -e 'const { Client } = require("pg"); const c = new Client({ connectionString: process.env.REPRO_POOLER_URL }); c.connect().then(() => c.query("select 1")).then(() => c.end()).then(() => process.exit(0), () => process.exit(1));' 2>/dev/null; then
    ready=1
    break
  fi
  sleep 0.5
done
[ "${ready}" = "1" ] || { echo "pgbouncer did not start" >&2; exit 1; }

echo "PostgreSQL: $(docker exec "${PG}" psql -h 127.0.0.1 -U postgres -d postgres -tAc 'show server_version') (${PG_IMAGE}), PgBouncer: $(docker exec "${POOLER}" pgbouncer --version | head -1) (${POOLER_IMAGE})"
failed=""
total=0
for script in repro/[0-9]*.mjs; do
  total=$((total + 1))
  if ! node "${script}"; then
    failed="${failed} ${script}"
  fi
done
echo
if [ -n "${failed}" ]; then
  echo "repro: FAILED:${failed}"
  exit 1
fi
echo "repro: all ${total} scripts passed"
