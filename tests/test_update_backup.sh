#!/usr/bin/env bash
# update.sh must not go on when the database copy failed. Runs the script in throwaway git clones with a fake
# sqlite3 (failing, full disk, damaged copy) and fake go/npm; nothing outside the temporary folder is touched.
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'chmod -R u+rwx "$tmp" 2>/dev/null; rm -rf "$tmp"' EXIT
fails=0
check() { if [ "$2" = 1 ]; then echo "ok   $1"; else echo "FAIL $1"; sed 's/^/     | /' "$tmp/log"; fails=$((fails + 1)); fi; }
git_() { git -c user.name=t -c user.email=t@example.org -c init.defaultBranch=main "$@"; }

mkdir "$tmp/bin" "$tmp/nosqlite"
for t in go npm; do printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/$t"; chmod +x "$tmp/bin/$t"; done
# a PATH without sqlite3 at all, whatever this machine has
for t in bash sh env git sed awk grep head date mkdir chmod cp rm dirname mktemp cat uname tr sort ls sleep; do ln -s "$(command -v $t)" "$tmp/nosqlite/$t"; done

# setup NAME: a clone that is one commit behind its origin, with a database and a -wal file
setup() {
  d="$tmp/$1"; mkdir -p "$d/origin"
  ( cd "$d/origin" && git_ init -q && cp "$root/update.sh" . && echo 'module x' >go.mod && printf '.env\ndata/\nbackups/\nbin/\n' >.gitignore && git_ add -A && git_ commit -qm one )
  git_ clone -q "$d/origin" "$d/app"
  ( cd "$d/origin" && echo new >new.txt && git_ add -A && git_ commit -qm two )
  mkdir "$d/app/data"; echo database >"$d/app/data/filehop.db"; echo newest >"$d/app/data/filehop.db-wal"
  echo "FILEHOP_DB=$d/app/data/filehop.db" >"$d/app/.env"
}
sqlite() { printf '#!/bin/sh\n%s\n' "$1" >"$tmp/bin/sqlite3"; chmod +x "$tmp/bin/sqlite3"; }
run() { ( cd "$d/app" && PATH="${P:-$tmp/bin:$PATH}" ./update.sh "$@" </dev/null ) >"$tmp/log" 2>&1; code=$?; }
updated() { [ -f "$d/app/new.txt" ]; }
copies() { ls "$d/app/backups" 2>/dev/null | wc -l | tr -d ' '; }

setup full
sqlite 'case "$2" in .backup*) f="${2#*\x27}"; echo part >"${f%\x27}"; echo "Error: database or disk is full" >&2; exit 1 ;; esac; echo ok'
sed -i.bak "s/\\\\x27/'/g" "$tmp/bin/sqlite3" 2>/dev/null
run --yes
check "a failing sqlite3 stops the update" "$( [ $code -ne 0 ] && ! updated && echo 1 || echo 0)"
check "the reason is shown and no half copy stays" "$(grep -q 'disk is full' "$tmp/log" && [ "$(copies)" = 0 ] && echo 1 || echo 0)"
run --yes --no-backup
check "--no-backup goes on" "$( [ $code -eq 0 ] && updated && echo 1 || echo 0)"

setup damaged
sqlite 'case "$2" in .backup*) exit 0 ;; esac; echo "row 1 missing"'
run --yes
check "a copy that fails its check stops the update" "$( [ $code -ne 0 ] && ! updated && echo 1 || echo 0)"

setup good
sqlite 'case "$2" in .backup*) exit 0 ;; esac; echo ok'
run --yes
check "a good copy lets the update run" "$( [ $code -eq 0 ] && updated && grep -q 'Database copied' "$tmp/log" && echo 1 || echo 0)"

setup plain
cp "$tmp/bin/go" "$tmp/bin/npm" "$tmp/nosqlite/"
P="$tmp/nosqlite" run --yes
check "without sqlite3 the -wal file is copied too, private to the user" "$( [ $code -eq 0 ] && updated && grep -q newest "$d"/app/backups/*.db-wal && [ -z "$(find "$d/app/backups" -type f -perm /077)" ] && echo 1 || echo 0)"

setup nospace
printf '#!/bin/sh\necho "cp: error writing: No space left on device" >&2\nexit 1\n' >"$tmp/cp-full"; chmod +x "$tmp/cp-full"
rm "$tmp/nosqlite/cp"; cp "$tmp/cp-full" "$tmp/nosqlite/cp"
P="$tmp/nosqlite" run --yes
check "a full disk during the plain copy stops the update" "$( [ $code -ne 0 ] && ! updated && grep -q 'No space left' "$tmp/log" && echo 1 || echo 0)"

setup nodb
rm "$d/app/data/filehop.db"*
run --yes
check "no database yet: says so and goes on" "$( [ $code -eq 0 ] && updated && grep -q 'nothing to copy' "$tmp/log" && echo 1 || echo 0)"
rm -r "$d/app/data"; ( cd "$d/app" && git_ reset -q --hard HEAD~1 )
run --yes
check "a database folder that cannot be reached stops the update" "$( [ $code -ne 0 ] && ! updated && echo 1 || echo 0)"

# install.sh copies the database before an app that ran on its own joins a hub: same rule
setup join
sqlite 'echo "Error: database or disk is full" >&2; exit 1'
{ echo 'set -eu; have() { command -v "$1" >/dev/null 2>&1; }; ok() { echo "$*"; }; die() { echo "$*"; exit 1; }'
  echo "APP=FileHop HOP_SLUG=filehop JOINING=1 DRY=0 JOIN_DB=$d/app/data/filehop.db"
  sed -n '/^hub_join_backup() {/,/^}/p' "$root/install.sh"; echo 'hub_join_backup; echo went on'; } >"$d/app/join.sh"
( cd "$d/app" && PATH="$tmp/bin:$PATH" bash join.sh ) >"$tmp/log" 2>&1; code=$?
check "install.sh does not join a hub without its copy" "$( [ $code -ne 0 ] && ! grep -q 'went on' "$tmp/log" && [ "$(copies)" = 0 ] && echo 1 || echo 0)"

[ "$fails" = 0 ] && echo "all good" || { echo "$fails failed"; exit 1; }
