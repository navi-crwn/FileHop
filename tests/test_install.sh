#!/usr/bin/env bash
# What install.sh does in a folder that has FileHop already, shown with --dry-run in throwaway folders, and that git
# and the Docker build leave the files alone that it writes. Nothing outside the temporary folder is touched.
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
fails=0
check() { if [ "$2" = 1 ]; then echo "ok   $1"; else echo "FAIL $1"; [ -f "$tmp/log" ] && sed 's/^/     | /' "$tmp/log"; fails=$((fails + 1)); fi; }

left=''
for f in .env .env.backup-20260101000000 bin/filehop data/filehop.db data/filehop.db-wal backups/filehop-1.db start.sh compose.local.yml deploy/generated/filehop.service; do
  git -C "$root" check-ignore -q "$f" || left="$left $f"
done
check "git ignores everything the installer writes${left:+ (not:$left)}" "$([ -z "$left" ] && echo 1 || echo 0)"
left=''; for f in '.env\*' bin data backups; do grep -qx "$f" "$root/.dockerignore" || left="$left $f"; done
check "settings, database and copies stay out of the Docker build${left:+ (not:$left)}" "$([ -z "$left" ] && echo 1 || echo 0)"

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
