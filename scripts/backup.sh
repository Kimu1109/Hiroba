#!/usr/bin/env bash
# Back up a Docker Compose deployment of Hiroba: the database and the uploaded images.
#   ./scripts/backup.sh [backup-dir]        (default: ./backups)
# Run it from the directory with docker-compose.yml, e.g. daily from cron:
#   17 3 * * * cd /srv/hiroba && ./scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail

out="${1:-./backups}"
stamp="$(date +%Y%m%d-%H%M%S)"
dir="$out/hiroba-$stamp"
mkdir -p "$dir"

echo "[$(date -Is)] dumping database"
docker compose exec -T db pg_dump -U hiroba -d hiroba --format=custom > "$dir/db.dump"

echo "[$(date -Is)] archiving uploaded images"
docker compose exec -T app tar -C /data -czf - . > "$dir/data.tar.gz"

tar -C "$out" -cf "$out/hiroba-$stamp.tar" "hiroba-$stamp" && rm -rf "$dir"
echo "[$(date -Is)] wrote $out/hiroba-$stamp.tar"

# keep the 14 most recent backups
ls -1t "$out"/hiroba-*.tar 2>/dev/null | tail -n +15 | xargs -r rm --
