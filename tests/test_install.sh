#!/usr/bin/env bash
# install.sh run once and run again (in the foreground, as a service, in Docker), uninstall.sh, and that git and the Docker
# build leave the files alone that they write. Works in throwaway folders with stand-ins for go, node, npm, git, docker,
# curl, lsof and php: nothing is downloaded or started, and nothing outside the temporary folder is touched.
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

is() { if "$@" >/dev/null 2>&1; then echo 1; else echo 0; fi; }
stub() { printf '#!/bin/sh\n%s\n' "$2" >"$tmp/bin/$1"; chmod +x "$tmp/bin/$1"; }
secret=0123456789012345678901234567890123456789
fresh() {   # a clone, a hub next to it, and the stand-ins
  rm -rf "$tmp/bin" "$tmp/app" "$tmp/hub" "$tmp/hel-hub" "$tmp/other"; mkdir -p "$tmp/bin" "$tmp/app" "$tmp/hub"; rm -f "$tmp/cloned" "$tmp/php" "$tmp/ran" "$tmp/busy" "$tmp/docker"; : >"$tmp/busy"
  stub npm :; stub node 'echo v24.0.0'
  stub git 'case "$*" in *clone*) echo "$*" >>"'"$tmp"'/cloned"; exit 1;; *describe*) cat "'"$tmp"'/version" 2>/dev/null || echo v1 ;; esac'
  stub docker 'echo "$*" >>"'"$tmp"'/docker"'
  stub curl 'echo "$*" >>"'"$tmp"'/asked"; sleep 1'
  # the port in the question is taken when it is a line of the file
  stub lsof 'for a in "$@"; do case "$a" in -iTCP:*) grep -qx "${a#-iTCP:}" "'"$tmp"'/busy"; exit ;; esac; done; exit 1'
  # the program that go builds writes down with which address and database it was started, and makes the database
  stub go 'case "$*" in "env GOVERSION") echo go1.99 ;; build*) printf "%s\n" "#!/bin/sh" "echo \"\$FILEHOP_ADDR \$FILEHOP_DB\" >>'"$tmp"'/ran" ": >>\"\$FILEHOP_DB\"" "exec sleep 20" >bin/filehop; chmod +x bin/filehop ;; esac'
  stub php 'echo "$*" >>"'"$tmp"'/php"; case "$*" in *"list --raw"*) echo "hop:app-add x" ;; *hop:app-add*) echo '"$secret"' ;; esac'
  cp "$root/install.sh" "$root/uninstall.sh" "$tmp/app/"; echo 'go 1.27' >"$tmp/app/go.mod"
  printf 'APP_URL=http://localhost:18930\n' >"$tmp/hub/.env"; : >"$tmp/hub/artisan"
}
run() { s="$1"; shift; rc=0; (cd "$tmp/app" && env -i HOME="$tmp" PATH="$tmp/bin:$PATH" PHP_BIN=php bash "./$s" --yes "$@" </dev/null) >"$tmp/log" 2>&1 || rc=$?; }
inst() { run install.sh --no-star "$@"; }
all() { [ "$rc" = 0 ] || { echo 0; return; }; for l in "$@"; do grep -qxF -- "$l" "$tmp/app/.env" || { echo "missing: $l" >>"$tmp/log"; echo 0; return; }; done; echo 1; }
mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
same() { [ "$rc" = 0 ] && cmp "$tmp/before" "$tmp/app/.env" >>"$tmp/log" 2>&1 && [ ! -e "$tmp/cloned" ] && [ ! -e "$tmp/hel-hub" ]; }

fresh; inst --hub existing --hub-dir "$tmp/hub" --port 18931
check "first install" "$(all FILEHOP_ADDR=127.0.0.1:18931 "FILEHOP_DB=$tmp/app/data/filehop.db" FILEHOP_BASE_URL=http://localhost:18931 FILEHOP_SSO_URL=http://localhost:18930 "FILEHOP_SSO_SECRET=$secret" FILEHOP_SSO_CLIENT=filehop "HOP_HUB_DIR=$tmp/hub")"
check "the settings, the data folder and the database are private" "$([ "$(mode "$tmp/app/.env") $(mode "$tmp/app/data") $(mode "$tmp/app/data/filehop.db")" = '600 700 600' ] && echo 1 || echo 0)"
check "start.sh keeps new files of the database private" "$(is grep -q '^umask 077' "$tmp/app/start.sh")"
cp "$tmp/app/.env" "$tmp/before"; echo 18931 >"$tmp/busy"; rm -f "$tmp/ran" "$tmp/php"; inst
check "again, while it runs: same hub, port, address and database" "$(same && echo 1 || echo 0)"
check "the hub hears the same address and port" "$(is grep -q -- '--url http://localhost:18931 .*--port 18931' "$tmp/php")"
check "the program that runs is not taken for the new one, and its database is left alone" "$([ "$(wc -l <"$tmp/ran")" -eq 1 ] && ! grep -q "18931\|$tmp/app/data" "$tmp/ran" && grep -q 'restart it' "$tmp/log" && echo 1 || echo 0)"
: >"$tmp/busy"; inst --port 18941
check "--port moves the server, its address and what the hub knows" "$([ "$(all FILEHOP_ADDR=127.0.0.1:18941 FILEHOP_BASE_URL=http://localhost:18941)" = 1 ] && is grep -q -- '--url http://localhost:18941 .*--port 18941' "$tmp/php" || echo 0)"
inst --data "$tmp/other"
check "an empty database next to the old one: refused" "$([ "$rc" != 0 ] && grep -q "FILEHOP_DB=$tmp/app/data/filehop.db" "$tmp/app/.env" && [ ! -e "$tmp/other/filehop.db" ] && grep -q 'move filehop.db' "$tmp/log" && echo 1 || echo 0)"
mv "$tmp/app/data" "$tmp/away"; inst
check "the disk with the database is not connected: refused, and no empty one in its place" "$([ "$rc" != 0 ] && [ ! -e "$tmp/app/data" ] && grep -q 'not connected' "$tmp/log" && echo 1 || echo 0)"
mkdir "$tmp/app/data"; inst
check "the same when only its empty folder is there" "$([ "$rc" != 0 ] && [ ! -e "$tmp/app/data/filehop.db" ] && echo 1 || echo 0)"
inst --data "$tmp/app/data"
check "and --data starts with an empty one on purpose" "$([ "$rc" = 0 ] && [ -f "$tmp/app/data/filehop.db" ] && echo 1 || echo 0)"
rm -r "$tmp/away"

# every script takes a value that is not there for an empty one: with set -e an error here would end it without a word
for s in install update uninstall; do
  { echo 'set -eu; set -o pipefail'; sed -n '/^# set_env FILE/,/^get_env() /p' "$root/$s.sh"
    echo 'cd "$1"; A="$(get_env ./no-such-file KEY)"; set_env ./made KEY "a\\b\"c\$d"; set_env ./made KEY "a\\b\"c\$d"; B="$(get_env ./made OTHER)"; [ "$A$B" = "" ] && [ "$(get_env ./made KEY)" = "a\\b\"c\$d" ] && echo fine'; } >"$tmp/env.sh"
  rm -f "$tmp/made"; bash "$tmp/env.sh" "$tmp" >"$tmp/log" 2>&1
  { sed '$d' "$tmp/env.sh"; echo 'cd "$1"; printf "%s\n" "# KEY=off goes without it" "KEY=true" >./made; set_env ./made KEY false; cat ./made'; } >"$tmp/env2.sh"
  check "$s.sh writes the line in use, not a comment that starts with the same word" "$([ "$(bash "$tmp/env2.sh" "$tmp" 2>&1)" = "# KEY=off goes without it
KEY=false" ] && echo 1 || echo 0)"
  check "$s.sh reads settings: no file, no key, and a value as it was written" "$(is grep -qx fine "$tmp/log")"
done

# a hub on another computer, a database elsewhere under another name, open to the network, and characters that need care
fresh; mkdir -p "$tmp/other/R&D \$1"; : >"$tmp/other/R&D \$1/mine.db"
cat >"$tmp/app/.env" <<ENV
FILEHOP_ADDR=:18951
FILEHOP_DB="$tmp/other/R&D \\\$1/mine.db"
FILEHOP_BASE_URL='https://files.example.test'
FILEHOP_SSO_URL=https://hub.example.test
FILEHOP_SSO_SECRET="p\\\$a\\"s\\\\s\\\`\\\` 0123456789012345678901234567"
FILEHOP_SSO_CLIENT=files
FILEHOP_STUN_URLS=
ENV
cp "$tmp/app/.env" "$tmp/before"; inst
check "a hub on another computer: kept with its secret, and nothing in .env changes" "$(same && echo 1 || echo 0)"
check "the program gets the database as it is written there" "$(is grep -qF "$tmp/other/R&D \$1/mine.db" "$tmp/ran")"
inst --hub-secret 'ab"c$d\e 0123456789012345678901234567890'
check "a secret with characters that need care comes back the same" "$([ "$rc" = 0 ] && [ "$(set -a; . "$tmp/app/.env"; printf %s "$FILEHOP_SSO_SECRET")" = 'ab"c$d\e 0123456789012345678901234567890' ] && inst && [ "$(set -a; . "$tmp/app/.env"; printf %s "$FILEHOP_SSO_SECRET")" = 'ab"c$d\e 0123456789012345678901234567890' ] && echo 1 || echo 0)"

fresh; inst --hub existing --hub-dir "$tmp/hub" --port 18931 --run systemd
u="$tmp/app/deploy/generated/filehop.service"
check "as a service" "$([ "$rc" = 0 ] && grep -qx "WorkingDirectory=$tmp/app" "$u" && grep -qx UMask=0077 "$u" && echo 1 || echo 0)"
cp "$tmp/app/.env" "$tmp/before"; cp "$u" "$tmp/unit"; inst
check "again: still a service, nothing changed" "$(same && cmp -s "$u" "$tmp/unit" && echo 1 || echo 0)"

fresh; inst --hub existing --hub-dir "$tmp/hub" --port 18931 --run docker; c="$tmp/app/compose.local.yml"
check "in Docker" "$([ "$(all FILEHOP_ADDR=:8080 FILEHOP_DB=/data/filehop.db FILEHOP_BASE_URL=http://localhost:18931)" = 1 ] && grep -q '"127.0.0.1:18931:8080"' "$c" && grep -qF "\"$tmp/app/data:/data\"" "$c" && echo 1 || echo 0)"
check "start.sh starts the container, for the start-all.sh of the hub" "$(is grep -q '^exec docker compose .*up' "$tmp/app/start.sh")"
: >"$tmp/app/data/filehop.db"; cp "$tmp/app/.env" "$tmp/before"; echo '    networks: [proxy]' >>"$c"; cp "$c" "$tmp/compose"; echo v2 >"$tmp/version"; inst
check "again: still Docker, same port, and the compose file keeps what was added" "$(same && sed 's/VERSION: "v2"/VERSION: "v1"/' "$c" | cmp -s - "$tmp/compose" && grep -q 'VERSION: "v2"' "$c" && echo 1 || echo 0)"
rm -f "$tmp/version"; inst --port 18941
check "another port: a new compose file, and the old one is kept" "$([ "$rc" = 0 ] && grep -q '"127.0.0.1:18941:8080"' "$c" && grep -q 'networks' "$c".backup-* && echo 1 || echo 0)"
inst --run foreground
check "from Docker to the foreground: same port and database, and the way to stop the container" "$([ "$(all FILEHOP_ADDR=127.0.0.1:18941 "FILEHOP_DB=$tmp/app/data/filehop.db" FILEHOP_BASE_URL=http://localhost:18941)" = 1 ] && [ ! -e "$c" ] && grep -q 'compose.local.yml.backup-[0-9]* down' "$tmp/log" && grep -q 'bin/filehop' "$tmp/app/start.sh" && echo 1 || echo 0)"
rm -f "$c".backup-*; inst --run docker
check "and back" "$([ "$(all FILEHOP_ADDR=:8080 FILEHOP_DB=/data/filehop.db)" = 1 ] && grep -q '"127.0.0.1:18941:8080"' "$c" && grep -qF "\"$tmp/app/data:/data\"" "$c" && echo 1 || echo 0)"
rm -f "$c" "$c".backup-*; inst
check "after uninstall.sh took the compose file: the database is found" "$([ "$rc" = 0 ] && grep -q "FILEHOP_DB=$tmp/app/data/filehop.db" "$tmp/app/.env" && echo 1 || echo 0)"
fresh; printf 'FILEHOP_DB=/data/filehop.db\nFILEHOP_SSO_URL=http://localhost:18930\nFILEHOP_SSO_SECRET=%s\n' "$secret" >"$tmp/app/.env"; inst
check "a database that nobody can find: asks for the folder instead of an empty start" "$([ "$rc" != 0 ] && [ ! -e "$tmp/app/data" ] && grep -q -- '--data DIR' "$tmp/log" && echo 1 || echo 0)"

# the script alone in an empty folder, as "curl | bash" runs it: it downloads the rest into the folder it is given
fresh; mkdir "$tmp/alone"; cp "$root/install.sh" "$tmp/alone/"
stub git 'case "$*" in *clone*) for d in "$@"; do :; done; mkdir -p "$d"; echo "go 1.27" >"$d/go.mod" ;; *describe*) echo v1 ;; esac'
rc=0; (cd "$tmp/alone" && env -i HOME="$tmp" PATH="$tmp/bin:$PATH" PHP_BIN=php bash ./install.sh --yes --no-star --dir "$tmp/new/filehop" --hub existing --hub-dir "$tmp/hub" --port 18931 </dev/null) >"$tmp/log" 2>&1 || rc=$?
check "a first install from nothing" "$([ "$rc" = 0 ] && grep -qx FILEHOP_ADDR=127.0.0.1:18931 "$tmp/new/filehop/.env" && [ -f "$tmp/new/filehop/data/filehop.db" ] && [ -x "$tmp/new/filehop/start.sh" ] && echo 1 || echo 0)"
rm -r "$tmp/new" "$tmp/alone"

for o in --port --hub-url --data --run; do fresh; inst "$o"; check "$o without a value: says so and stops" "$([ "$rc" = 2 ] && grep -q -- "$o needs a value" "$tmp/log" && echo 1 || echo 0)"; done

# uninstall.sh --purge takes FileHop's own files, never a folder with somebody's other files in it
fresh; mkdir "$tmp/other"; echo mine >"$tmp/other/holiday.txt"; inst --hub existing --hub-dir "$tmp/hub" --port 18931 --data "$tmp/other"
: >"$tmp/other/filehop.db-wal"; run uninstall.sh
check "uninstall.sh keeps settings and database" "$([ "$rc" = 0 ] && [ -f "$tmp/app/.env" ] && [ -f "$tmp/other/filehop.db" ] && [ ! -e "$tmp/app/start.sh" ] && ! grep -q 'rm -rf' "$tmp/log" && echo 1 || echo 0)"
run uninstall.sh --purge
check "--purge removes the database, and leaves other files in that folder alone" "$([ "$rc" = 0 ] && [ ! -e "$tmp/app/.env" ] && [ "$(ls "$tmp/other")" = holiday.txt ] && grep -q 'other files' "$tmp/log" && echo 1 || echo 0)"
check "it named the database before, and what stays after" "$(grep -qx "    $tmp/other/filehop.db" "$tmp/log" && grep -qx '    holiday.txt' "$tmp/log" && echo 1 || echo 0)"
# data in a relative folder, with files of somebody else there, in backups/ and in bin/
mkdir -p "$tmp/app/store" "$tmp/app/backups" "$tmp/app/bin"; for f in store/filehop.db store/mine.txt backups/filehop-20260101-010101.db backups/mine.txt bin/filehop bin/mine.sh; do echo x >"$tmp/app/$f"; done
echo FILEHOP_DB=store/filehop.db >"$tmp/app/.env"; run uninstall.sh --purge
check "a relative folder: only the files of FileHop go, there, in backups/ and in bin/" "$([ "$rc" = 0 ] && [ "$(cd "$tmp/app" && find store backups bin -type f | sort | tr '\n' ' ')" = 'backups/mine.txt bin/mine.sh store/mine.txt ' ] && echo 1 || echo 0)"
echo FILEHOP_DB= >"$tmp/app/.env"; echo x >"$tmp/app/filehop.db"; run uninstall.sh --purge
check "an empty setting: the database in the folder of the program goes, the folder stays" "$([ "$rc" = 0 ] && [ ! -e "$tmp/app/filehop.db" ] && [ -f "$tmp/app/go.mod" ] && [ -f "$tmp/app/store/mine.txt" ] && echo 1 || echo 0)"
mkdir "$tmp/home"; echo x >"$tmp/home/filehop.db"; echo "FILEHOP_DB=$tmp/home/filehop.db" >"$tmp/app/.env"
(cd "$tmp/app" && env -i HOME="$tmp/home" PATH="$tmp/bin:$PATH" bash ./uninstall.sh --yes --purge </dev/null) >"$tmp/log" 2>&1
check "the home folder is never removed, also when nothing else is in it" "$([ -d "$tmp/home" ] && [ ! -e "$tmp/home/filehop.db" ] && echo 1 || echo 0)"

# folders with a space: a printed command is one that can be copied
fresh; mkdir "$tmp/my disk"; mv "$tmp/app" "$tmp/my apps"; ln -s "my apps" "$tmp/app"; mv "$tmp/hub" "$tmp/my hub"
(cd "$tmp/my apps" && env -i HOME="$tmp" PATH="$tmp/bin:$PATH" PHP_BIN=php bash ./install.sh --yes --no-star --hub existing --hub-dir "$tmp/my hub" --port 18931 --data "$tmp/my disk" --run systemd </dev/null) >"$tmp/log" 2>&1; rc=$?
line="$(sed -n 's/^ *\(sudo cp .*\.service\) .*/\1/p' "$tmp/log")"
check "with a space in the folder: the printed copy command names one file" "$([ "$rc" = 0 ] && eval "set -- $line" && [ $# = 3 ] && [ -f "$3" ] && echo 1 || echo 0)"
line="$(sed -n 's/^ *Start the hub and every app: *\(.*start-all\.sh\) .*/\1/p' "$tmp/log")"
check "and the line that starts the hub names one file" "$(eval "set -- $line" && [ "$#$1" = "1$tmp/my hub/start-all.sh" ] && echo 1 || echo 0)"
check "and the service starts one program" "$(is grep -qx "ExecStart=\"$tmp/my apps/bin/filehop\"" "$tmp/my apps/deploy/generated/filehop.service")"
(cd "$tmp/my apps" && env -i HOME="$tmp" PATH="$tmp/bin:$PATH" PHP_BIN=php bash ./install.sh --yes --no-star --run foreground </dev/null) >"$tmp/log" 2>&1
line="$(sed -n 's/^ *Start it: *\(cd .*\) && .*/\1/p' "$tmp/log")"
check "the printed cd goes there" "$([ -n "$line" ] && [ "$(eval "$line" && pwd)" = "$tmp/my apps" ] && echo 1 || echo 0)"
(cd "$tmp/my apps" && env -i HOME="$tmp" PATH="$tmp/bin:$PATH" bash ./uninstall.sh --yes --purge </dev/null) >"$tmp/log" 2>&1
line="$(sed -n 's/.*sure: *rm -rf //p' "$tmp/log")"
check "the printed rm names one folder, and the data folder with a space went" "$(eval "set -- $line" && [ "$#$1" = "1$tmp/my apps" ] && [ ! -e "$tmp/my disk" ] && echo 1 || echo 0)"

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
