#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# Both mysqldump and PURGE derive host, TCP port, user and password from the same
# DATABASE_URL. Legacy MYSQL_HOST/USER/PASSWORD must not choose another server.
exec "${DEPLOY_NODE_BIN:-node}" "$SCRIPT_DIR/mysql-maintenance.mjs"
