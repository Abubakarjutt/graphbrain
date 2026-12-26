#!/usr/bin/env bash
# Stops the test stack and deletes its data.
set -euo pipefail
cd "$(dirname "$0")"

# First, because it is attached to Supabase's network.
docker compose -f powersync/docker-compose.yml down -v
supabase stop --no-backup --workdir .
