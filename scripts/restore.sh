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

if [ ! -f "$src/db.dump" ] && docker compose config --services | grep -qx db; then
  echo "this backup is from the one-container setup (built-in database); restore it there"; exit 1
fi
docker compose stop app
if [ -f "$src/db.dump" ]; then
  docker compose config --services | grep -qx db || { echo "this backup is from the PostgreSQL setup; restore it there"; docker compose start app; exit 1; }
  echo "restoring database"
  docker compose exec -T db pg_restore -U hiroba -d hiroba --clean --if-exists --no-owner < "$src/db.dump"
fi
echo "restoring images (and, in the one-container setup, the database)"
docker compose run --rm --no-deps -T --entrypoint sh app -c 'rm -rf /data/* && tar -C /data -xzf -' < "$src/data.tar.gz"
docker compose start app
echo "done"
