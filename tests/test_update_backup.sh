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
for t in bash sh env; do ln -s "$(command -v $t)" "$tmp/nosqlite/$t"; done
# these run with the PATH this test was started with, so a wrapper of somebody's own around one still works
for t in git sed awk grep head date mkdir chmod cp rm dirname mktemp cat uname tr sort ls sleep; do
  printf '#!/bin/sh\nPATH="%s" exec %s "$@"\n' "$PATH" "$t" >"$tmp/nosqlite/$t"; chmod +x "$tmp/nosqlite/$t"
done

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

docker_paths() { echo 'FILEHOP_DB="/data/filehop.db"' >"$d/app/.env"; printf 'services:\n  filehop:\n    volumes:\n      - "%s:/data"\n' "$d/app/data" >"$d/app/compose.local.yml"; }
good='case "$2" in .backup*) f="${2#.backup ?}"; cat "$1" >"${f%?}"; exit ;; esac; echo ok'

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

setup running; echo 'FILEHOP_ADDR=127.0.0.1:18931' >>"$d/app/.env"
printf '#!/bin/sh\ncase "$*" in *:18931*) exit 0 ;; esac; exit 1\n' >"$tmp/bin/lsof"; printf '#!/bin/sh\nexit 3\n' >"$tmp/bin/systemctl"; chmod +x "$tmp/bin/lsof" "$tmp/bin/systemctl"
run --yes
check "while the old program runs: says that it still does" "$( [ $code -eq 0 ] && updated && grep -q 'still runs the old program' "$tmp/log" && echo 1 || echo 0)"
rm "$tmp/bin/lsof" "$tmp/bin/systemctl"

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

setup dockerupdate; docker_paths
sqlite "$good"; printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/docker"; chmod +x "$tmp/bin/docker"; run --yes
check "a Docker install: the database in the mounted folder is copied" "$( [ $code -eq 0 ] && updated && grep -q '^database' "$d"/app/backups/*.db && echo 1 || echo 0)"
# after the update: does the new version answer, or still the old one?
again() { ( cd "$d/app" && git_ reset -q --hard HEAD~1; printf '    ports:\n      - "127.0.0.1:18931:8080"\n' >>compose.local.yml ); HOP_WAIT=0 run --yes; }
export HOP_WAIT=0
printf '#!/bin/sh\necho '"'"'{"version":"old"}'"'"'\n' >"$tmp/bin/curl"; chmod +x "$tmp/bin/curl"; again
check "Docker: the old version still answers, and the script says so" "$( [ $code -eq 0 ] && grep -q 'does not answer on port 18931' "$tmp/log" && echo 1 || echo 0)"
printf '#!/bin/sh\necho "{\\"version\\":\\"%s\\"}"\n' "$(cd "$d/app" && git describe --tags --always)" >"$tmp/bin/curl"; again
check "Docker: the new version answers" "$( [ $code -eq 0 ] && grep -q 'The new version answers on port 18931' "$tmp/log" && echo 1 || echo 0)"
rm "$tmp/bin/curl"
( cd "$d/app" && git_ reset -q --hard HEAD~1; rm -rf backups; echo 'services: {}' >compose.local.yml ); run --yes
check "a Docker install whose data folder is unknown stops" "$( [ $code -ne 0 ] && ! updated && echo 1 || echo 0)"

check "and never says there is nothing to copy" "$(grep -q 'nothing to copy' "$tmp/log" && echo 0 || echo 1)"
printf 'services:\n  filehop:\n    volumes:\n      - filehop-data:/data\n' >"$d/app/compose.local.yml"; run --yes
check "a Docker install with a named volume stops and names the path in .env" "$( [ $code -ne 0 ] && ! updated && grep -q ' /data/filehop.db' "$tmp/log" && ! grep -q 'nothing to copy' "$tmp/log" && echo 1 || echo 0)"
rm "$d/app/compose.local.yml"; run --yes
check "the same without compose.local.yml: stops with the reason" "$( [ $code -ne 0 ] && ! updated && grep -q ' /data/filehop.db' "$tmp/log" && echo 1 || echo 0)"
cp "$root/uninstall.sh" "$d/app/"; ( cd "$d/app" && bash ./uninstall.sh --yes --dry-run </dev/null ) >"$tmp/log" 2>&1; code=$?
check "uninstall.sh there: names the database in the folder that install.sh makes" "$( [ $code -eq 0 ] && grep -qF "$d/app/data/filehop.db" "$tmp/log" && echo 1 || echo 0)"
mv "$d/app/data" "$d/moved"; ( cd "$d/app" && bash ./uninstall.sh --yes --purge --dry-run </dev/null ) >"$tmp/log" 2>&1; code=$?
check "and when it is not there either: says that the data folder is not known, and does not end without a word" "$( [ $code -eq 0 ] && grep -q 'Will keep:.*data folder' "$tmp/log" && echo 1 || echo 0)"
mv "$d/moved" "$d/app/data"; rm "$d/app/uninstall.sh"; run --yes --no-backup
check "--no-backup goes on there too" "$( [ $code -eq 0 ] && updated && echo 1 || echo 0)"

setup nosetting; : >"$d/app/.env"; echo inthefolder >"$d/app/filehop.db"
sqlite "$good"; run --yes
check "no FILEHOP_DB in .env: the file the server uses then is copied" "$( [ $code -eq 0 ] && updated && grep -q inthefolder "$d"/app/backups/*.db && echo 1 || echo 0)"
setup nosettingdocker; docker_paths; : >"$d/app/.env"; sed -i.bak "s#$d/app/data#./data#" "$d/app/compose.local.yml"; run --yes
check "the same in Docker, with a relative folder" "$( [ $code -eq 0 ] && updated && grep -q '^database' "$d"/app/backups/*.db && echo 1 || echo 0)"

# install.sh copies the database before an app that ran on its own joins a hub: same rule, and before the hub is
# touched. The two pieces are taken out of the script: finding the database, and copying it.
join() {
  { echo 'set -eu; have() { command -v "$1" >/dev/null 2>&1; }; ok() { echo "$*"; }; warn() { echo "$*"; }; die() { echo "$*"; exit 1; }'
    sed -n '/^get_env() /p; /^hub_join_backup() {/,/^}/p' "$root/install.sh"
    echo "APP=FileHop HOP_SLUG=filehop JOINING=1 DRY=0 DIR=$d/app DATA=$d/app/elsewhere"
    sed -n '/^find_db() {/,/^}/p; /^no_db_yet() /p' "$root/install.sh"
    echo 'find_db "$DIR"; OLD_DB="$FOUND_DB"'; sed -n '/^JOIN_DB=/p' "$root/install.sh"
    echo 'hub_join_backup; echo went on'; } >"$d/app/join.sh"
  ( cd "$d/app" && PATH="${P:-$tmp/bin:$PATH}" bash join.sh ) >"$tmp/log" 2>&1; code=$?
}
stopped() { [ $code -ne 0 ] && ! grep -q 'went on' "$tmp/log" && [ "$(copies)" = 0 ]; }
setup join
sqlite 'echo "Error: database or disk is full" >&2; exit 1'; join
check "install.sh does not join a hub without its copy" "$(stopped && echo 1 || echo 0)"
sqlite 'case "$2" in .backup*) exit 0 ;; esac; echo "row 1 missing"'; join
check "nor with a copy that fails its check" "$(stopped && echo 1 || echo 0)"
docker_paths; join
check "a Docker install is copied too (and stops when that fails)" "$(stopped && echo 1 || echo 0)"
sqlite "$good"; join
check "a Docker install with a good copy joins" "$( [ $code -eq 0 ] && grep -q 'went on' "$tmp/log" && grep -q '^database' "$d"/app/backups/*.db && echo 1 || echo 0)"
rm -r "$d/app/backups" "$d/app/compose.local.yml"; join
check "a Docker install whose data folder is unknown stops, with the reason" "$(stopped && grep -q 'did not join' "$tmp/log" && echo 1 || echo 0)"
printf '    volumes:\n      - filehop-data:/data\n' >"$d/app/compose.local.yml"; join
check "so does one with a named volume, and it never says there is nothing to copy" "$(stopped && grep -q 'did not join' "$tmp/log" && ! grep -q 'nothing to copy' "$tmp/log" && echo 1 || echo 0)"
rm "$d/app/compose.local.yml"; echo "FILEHOP_DB=$d/app/data/new.db" >"$d/app/.env"; join
check "never started: says there is nothing to copy and goes on" "$( [ $code -eq 0 ] && grep -q 'nothing to copy' "$tmp/log" && grep -q 'went on' "$tmp/log" && echo 1 || echo 0)"
check "the copy comes before the hub is installed or told" "$(awk '/^hub_join_backup /{c=NR} /^  hub_install_new$/{n=NR} /^hub_register /{r=NR} END{exit !(c && c<n && c<r)}' "$root/install.sh" && echo 1 || echo 0)"
check "no help text offers the standalone mode that is gone" "$(grep -q 'new | standalone' "$root"/install.sh "$root"/update.sh "$root"/uninstall.sh && echo 0 || echo 1)"

[ "$fails" = 0 ] && echo "all good" || { echo "$fails failed"; exit 1; }
