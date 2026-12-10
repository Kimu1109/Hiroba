#!/usr/bin/env bash
# Back up a Docker Compose deployment of Hiroba: the database and the uploaded images
# (PostgreSQL setup, or the one-container setup with the built-in database).
#   ./scripts/backup.sh [backup-dir]        (default: ./backups)
# Run it from the directory with docker-compose.yml, e.g. daily from cron:
#   17 3 * * * cd /srv/hiroba && ./scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail

out="${1:-./backups}"
stamp="$(date +%Y%m%d-%H%M%S)"
dir="$out/hiroba-$stamp"
mkdir -p "$dir"

if docker compose config --services | grep -qx db; then
  echo "[$(date -Is)] dumping database"
  docker compose exec -T db pg_dump -U hiroba -d hiroba --format=custom > "$dir/db.dump"
  echo "[$(date -Is)] archiving uploaded images"
  docker compose exec -T app tar -C /data -czf - . > "$dir/data.tar.gz"
else
  # one-container setup (docker-compose.lite.yml): the database files are in /data too.
  # Copying them while the app runs could catch them half-written, so the app pauses for the copy.
  echo "[$(date -Is)] stopping the app for a consistent copy"
  docker compose stop app
  trap 'docker compose start app' EXIT
  echo "[$(date -Is)] archiving database and images"
  docker compose run --rm --no-deps -T --entrypoint tar app -C /data -czf - . > "$dir/data.tar.gz"
  docker compose start app
  trap - EXIT
fi

tar -C "$out" -cf "$out/hiroba-$stamp.tar" "hiroba-$stamp" && rm -rf "$dir"
echo "[$(date -Is)] wrote $out/hiroba-$stamp.tar"

# keep the 14 most recent backups
ls -1t "$out"/hiroba-*.tar 2>/dev/null | tail -n +15 | xargs -r rm --
