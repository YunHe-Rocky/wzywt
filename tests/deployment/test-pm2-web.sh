#!/usr/bin/env bash
set -euo pipefail

# The Linux daemon uses sockets under PM2_HOME. Windows uses global named pipes.
[[ "$(node -p 'process.platform')" == linux ]] || { echo "PM2 Web smoke requires Linux" >&2; exit 1; }
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
[[ -s "$root/.next/BUILD_ID" ]] || { echo "Run npm run build first" >&2; exit 1; }
pm2="$(type -P pm2)"
port="$(node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
origin="http://127.0.0.1:$port"
runtime="$(mktemp -d /tmp/wzywt-pm2-web.XXXXXXXX)"
release="${runtime##*/}"

run_pm2() {
  env -i PATH="$PATH" HOME="$runtime" PM2_HOME="$runtime/pm2" \
    APP_DIR="$runtime/current" APP_RELEASE_ID="$release" DEPLOY_PROJECT_NAME=pm2-smoke \
    DEPLOY_WEB_HOST=127.0.0.1 DEPLOY_WEB_PORT="$port" DEPLOY_ENVIRONMENT=local PUBLIC_ORIGIN="$origin" \
    SESSION_SECRET=isolated-pm2-http-smoke-session-secret \
    DATABASE_URL=mysql://fixture:fixture@127.0.0.1:1/pm2_test \
    MEDIA_STORAGE_DIR="$runtime/media" AVATAR_DIR="$runtime/avatars" "$pm2" "$@"
}
cleanup() {
  local status=$?
  if (( status != 0 )); then run_pm2 logs pm2-smoke-web --nostream --lines 40 || true; fi
  if ! run_pm2 kill; then
    echo "Failed to stop the isolated PM2 daemon; retaining $runtime" >&2
    exit 1
  fi
  rm -rf -- "$runtime"
  exit "$status"
}
trap cleanup EXIT

# Stage the production build without loading a developer's .env or starting Cron.
mkdir -p "$runtime/release" "$runtime/media" "$runtime/avatars"
for item in .next node_modules public scripts src package.json ecosystem.config.js next.config.js; do
  ln -s "$root/$item" "$runtime/release/$item"
done
ln -s "$runtime/release" "$runtime/current"
run_pm2 startOrReload "$runtime/current/ecosystem.config.js" --only pm2-smoke-web --update-env

curl --fail --silent --show-error --retry 30 --retry-connrefused --retry-delay 1 \
  --retry-max-time 60 --max-time 4 "$origin/api/health?mode=live" > "$runtime/health.json"
node "$root/scripts/deployment/verify-deploy-state.mjs" health "$release" < "$runtime/health.json"
mobile='Mozilla/5.0 iPhone Mobile'
redirect="$(curl --silent --show-error --max-time 5 -A "$mobile" -o /dev/null \
  -w '%{http_code} %{redirect_url}' "$origin/?entry=pm2")"
[[ "$redirect" == "307 $origin/m?entry=pm2" ]] || { echo "Unexpected mobile redirect: $redirect" >&2; exit 1; }
status="$(curl --silent --show-error --max-time 10 -A "$mobile" -o /dev/null -w '%{http_code}' "$origin/m/login")"
[[ "$status" == 200 ]] || { echo "Mobile login returned HTTP $status" >&2; exit 1; }
echo "PM2 serves release $release over HTTP with working mobile entry"
