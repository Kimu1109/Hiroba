#!/usr/bin/env bash
# Restore a backup made by backup.sh. Replaces the current database and images!
#   ./scripts/restore.sh backups/hiroba-YYYYmmdd-HHMMSS.tar
set -euo pipefail

file="${1:?usage: restore.sh <backup.tar>}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
tar -C "$tmp" -xf "$file"
src="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -1)"

read -r -p "This replaces the database and uploaded images. Type 'restore' to continue: " ok
[ "$ok" = "restore" ] || { echo "aborted"; exit 1; }

docker compose stop app
echo "restoring database"
docker compose exec -T db pg_restore -U hiroba -d hiroba --clean --if-exists --no-owner < "$src/db.dump"
echo "restoring images"
docker compose run --rm --no-deps -T --entrypoint sh app -c 'rm -rf /data/* && tar -C /data -xzf -' < "$src/data.tar.gz"
docker compose start app
echo "done"
