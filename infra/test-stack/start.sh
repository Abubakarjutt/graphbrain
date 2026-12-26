#!/usr/bin/env bash
# Starts the test stack: Supabase, then PowerSync with infra/powersync/sync-streams.yaml.
# Run it again after changing a migration or the streams.
set -euo pipefail
cd "$(dirname "$0")"

supabase start --workdir . -x postgrest,imgproxy
# A stack that is already up is left as it is, also one from before it had Storage.
docker inspect supabase_storage_graphbrain-test >/dev/null 2>&1 || {
  echo 'The running test stack has no Storage. Run stack:stop (this deletes its data), then this again.' >&2
  exit 1
}
supabase migration up --local --workdir .

# The migration creates this role without a password.
docker exec supabase_db_graphbrain-test psql -U postgres -qc \
  "alter role powersync_role password 'powersync_local'"

docker compose -f powersync/docker-compose.yml up -d --wait storage
# Recreated every time, because the service reads its streams only when it starts.
docker compose -f powersync/docker-compose.yml up -d --wait --force-recreate --no-deps powersync

# While the service copies the tables for changed streams it still serves the old ones.
for _ in $(seq 60); do
  if curl -sf -X POST http://127.0.0.1:55328/api/admin/v1/diagnostics \
    -H 'Authorization: Bearer local-test-diagnostics' |
    node -e '
      let text = ""
      process.stdin.on("data", (d) => (text += d)).on("end", () => {
        const { active_sync_rules: active, deploying_sync_rules: next } = JSON.parse(text).data
        for (const e of next?.errors ?? []) if (e.level === "fatal") console.error(e.message)
        const done = active?.connections.every((c) => c.initial_replication_done)
        process.exit(done && !next ? 0 : 1)
      })'; then
    echo 'PowerSync is ready on http://127.0.0.1:55328'
    exit 0
  fi
  sleep 2
done
echo 'PowerSync did not finish copying the tables. See: docker logs graphbrain-test-powersync-powersync-1' >&2
exit 1
