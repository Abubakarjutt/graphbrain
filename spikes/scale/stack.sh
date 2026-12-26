#!/usr/bin/env bash
# Runs src/scale.mjs on the test stack (containers graphbrain-test*, ports 553xx) with tables and
# streams of its own, and always removes both again. Take the stack's lock first.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
export SPIKE_STREAMS="$PWD/.streams.yaml"
psql() { docker exec -i supabase_db_graphbrain-test psql -U postgres -v ON_ERROR_STOP=1 -q "$@"; }

# Until PowerSync has copied the tables and serves streams with (yes) or without (no) the spike's.
served() {
  for _ in $(seq 300); do
    state=$(curl -sf -X POST http://127.0.0.1:55328/api/admin/v1/diagnostics -H 'Authorization: Bearer local-test-diagnostics' |
      node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const {active_sync_rules:a,deploying_sync_rules:n}=JSON.parse(t).data
        for (const e of n?.errors??[]) if (e.level==="fatal") console.error(e.message)
        console.log(!n && a?.connections.every(c=>c.initial_replication_done) && JSON.stringify(a).includes("spike_")===(process.argv[1]==="yes") ? "ready" : "waiting")})' "$1" || true)
    [ "$state" = ready ] && return
    sleep 2
  done
  return 1
}

drop() {
  psql -c 'drop table if exists public.spike_projects, public.spike_project_members, public.spike_project_people,
    public.spike_project_statuses, public.spike_tasks, public.spike_task_updates, public.spike_comments, public.spike_task_events'
}
restore() {
  rm -f "$SPIKE_STREAMS"
  drop
  "$root/infra/test-stack/start.sh" >/dev/null || true # recreates PowerSync with the app's own streams
  if served no; then echo 'Test stack restored.'; else echo 'TEST STACK NOT RESTORED: run stack:start' >&2; fi
}
trap restore EXIT

drop
psql < setup.sql
cat "$root/infra/powersync/sync-streams.yaml" stream.yaml > "$SPIKE_STREAMS"
docker compose -f "$root/infra/test-stack/powersync/docker-compose.yml" -f docker-compose.override.yml \
  up -d --wait --force-recreate --no-deps powersync
served yes || { echo 'PowerSync never took the spike streams' >&2; exit 1; }
"$root/node_modules/.bin/tsx" src/scale.mjs
