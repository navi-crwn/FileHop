#!/usr/bin/env bash
# FileHop: update. Run it in the folder where it is installed. --help lists the options.
APP='FileHop'; SLUG='filehop'; HOP_SLUG='filehop'; HUB_KEY='FILEHOP_SSO_URL'; REPO='FileHop'; PORT_DEFAULT=8095
# ---------------------------------------------------------------------------
# Shared helpers (the same in every HOP installer). Plain bash 3.2+, no extras.
# ---------------------------------------------------------------------------
set -eu
set -o pipefail

if [ -t 1 ]; then
  B=$'\033[1m'; D=$'\033[2m'; R=$'\033[31m'; G=$'\033[32m'; Y=$'\033[33m'; C=$'\033[36m'; Z=$'\033[0m'
else
  B=''; D=''; R=''; G=''; Y=''; C=''; Z=''
fi
say()  { printf '%s\n' "$*"; }
hdr()  { printf '\n%s== %s ==%s\n' "$B" "$*" "$Z"; }
ok()   { printf ' %s✓%s %s\n' "$G" "$Z" "$*"; }
warn() { printf ' %s!%s %s\n' "$Y" "$Z" "$*" >&2; }
bad()  { printf ' %s✗%s %s\n' "$R" "$Z" "$*" >&2; }
die()  { bad "$*"; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

YES=0; DRY=0; STAR=ask; INTERACTIVE=0
[ -t 0 ] && INTERACTIVE=1
# Run through "curl ... | bash": stdin is the script, so ask on the terminal instead.
claim_tty() {
  [ "$INTERACTIVE" = 1 ] && return 0
  case " $* " in *" --yes "*|*" -y "*) return 0 ;; esac
  if (: </dev/tty) 2>/dev/null; then exec </dev/tty; INTERACTIVE=1; fi
}

# ask VAR "Question" "default": skips the question when VAR is already set
# (by a flag or the environment), and takes the default with --yes.
ask() {
  local var="$1" q="$2" def="${3-}" cur reply
  eval "cur=\${$var-}"
  [ -n "$cur" ] && return 0
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then eval "$var=\$def"; return 0; fi
  if [ -n "$def" ]; then printf ' %s?%s %s %s[%s]%s ' "$C" "$Z" "$q" "$D" "$def" "$Z"; else printf ' %s?%s %s ' "$C" "$Z" "$q"; fi
  IFS= read -r reply || reply=''
  eval "$var=\${reply:-\$def}"
}
# ask_secret VAR "Question": no echo; empty means "generate" or "skip" for the caller.
ask_secret() {
  local var="$1" q="$2" cur reply
  eval "cur=\${$var-}"
  [ -n "$cur" ] && return 0
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then eval "$var=''"; return 0; fi
  printf ' %s?%s %s ' "$C" "$Z" "$q"
  IFS= read -rs reply || reply=''; printf '\n'
  eval "$var=\$reply"
}
# choose VAR "Question" default opt...: the answer is one of the options.
choose() {
  local var="$1" q="$2" def="$3" cur a ok_=0; shift 3
  eval "cur=\${$var-}"
  if [ -n "$cur" ]; then for a in "$@"; do [ "$a" = "$cur" ] && ok_=1; done; [ $ok_ = 1 ] && return 0; die "--$var: '$cur' is not one of: $*"; fi
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then eval "$var=\$def"; return 0; fi
  while :; do
    ask _pick "$q ($*)" "$def"; a="$_pick"; _pick=''
    for ok_ in "$@"; do [ "$ok_" = "$a" ] && { eval "$var=\$a"; return 0; }; done
    warn "Please type one of: $*"
  done
}
# confirm "Question" y|n: true when the answer is yes.
confirm() {
  local q="$1" def="${2:-y}" reply hint='[Y/n]'
  [ "$def" = n ] && hint='[y/N]'
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then [ "$def" = y ]; return; fi
  printf ' %s?%s %s %s%s%s ' "$C" "$Z" "$q" "$D" "$hint" "$Z"
  IFS= read -r reply || reply=''
  case "${reply:-$def}" in y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
}
# proceed "Question": like confirm (default no), but --yes means yes. For steps the person asked for by name.
proceed() { [ "$YES" = 1 ] && return 0; confirm "$1" n; }
rand_hex() { if have openssl; then openssl rand -hex "$1"; else LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c $(( $1 * 2 )); fi; }

# set_env FILE KEY VALUE: replace "KEY=" or "#KEY=", or append. The new content is built in a
# temporary file next to FILE (same owner, group and mode) and moved over it, so FILE is never
# truncated half way: if anything fails, the old file is still there untouched.
# A value with anything but plain letters goes in double quotes, for a shell, for systemd and for docker compose.
_ENV_TMP=''
cleanup_env_tmp() { [ -n "$_ENV_TMP" ] && rm -f "$_ENV_TMP"; _ENV_TMP=''; return 0; }
set_env() {
  local f="$1" k="$2" v="$3" p
  case "$v" in *[!A-Za-z0-9_./:@%+,=-]*|'') v="\"$(printf '%s' "$v" | sed 's/[\\"$`]/\\&/g')\"" ;; esac
  _ENV_TMP="$(umask 077; mktemp "$f.XXXXXX")" || return 1
  # cp -p carries over mode and group (and the owner when allowed); its content is replaced next
  if [ -f "$f" ]; then cp -p "$f" "$_ENV_TMP" 2>/dev/null || chmod 600 "$_ENV_TMP"; fi
  # A line in use comes before one behind a #: that one can be a sentence about the setting.
  p="^#? *${k}="; if grep -q "^${k}=" "$f" 2>/dev/null; then p="^${k}="; fi
  if grep -qE "$p" "$f" 2>/dev/null; then
    # through the environment: awk -v would take the backslashes out of the value
    K="$k" V="$v" P="$p" awk 'BEGIN{d=0; k=ENVIRON["K"]; v=ENVIRON["V"]; p=ENVIRON["P"]} { if (!d && $0 ~ p) { print k "=" v; d=1 } else print }' "$f" >"$_ENV_TMP" || { cleanup_env_tmp; return 1; }
  else
    { cat "$f" 2>/dev/null || true; printf '%s=%s\n' "$k" "$v"; } >"$_ENV_TMP" || { cleanup_env_tmp; return 1; }
  fi
  mv -f "$_ENV_TMP" "$f" || { cleanup_env_tmp; return 1; }
  _ENV_TMP=''
}
# the reverse of set_env; a value in single quotes, written by hand, is taken as it stands. No file yet: no value, and no
# error, which would end the script without a word.
get_env() { [ -f "$1" ] || return 0; sed -n "s/^$2=//p" "$1" 2>/dev/null | head -1 | sed -e "s/^'\\(.*\\)'\$/\\1/" -e t -e '/^"/!b' -e 's/^"//; s/"$//; s/\\\(["$`\\]\)/\1/g'; }

# a path in a command that is printed for copying: a space in it must not make two of it
q() { printf '%q' "$1"; }

port_free() {
  if have lsof; then ! lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  elif have ss; then ! ss -ltn "sport = :$1" 2>/dev/null | grep LISTEN >/dev/null
  else ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; fi
}
free_port() { local p="$1"; while ! port_free "$p"; do p=$((p + 1)); done; echo "$p"; }
disk_free_mb() { df -Pm "${1:-.}" 2>/dev/null | awk 'NR==2{print $4}'; }
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }  # version_ge HAVE NEED
open_url() { if have open; then open "$1" >/dev/null 2>&1 || true; elif have xdg-open; then xdg-open "$1" >/dev/null 2>&1 || true; else say "   $1"; fi; }

# After a good install: one question, never silent, never repeated, nothing sent anywhere.
star_prompt() {
  local url="https://github.com/navi-crwn/$REPO"
  [ "$STAR" = no ] && { say "   ${D}If you like $APP: $url${Z}"; return 0; }
  if [ "$STAR" = yes ] || confirm "Open the GitHub page of $APP so you can star it?" y; then
    if have gh && gh auth status >/dev/null 2>&1 && confirm "Star it right now with your GitHub login (gh)?" n; then
      gh api -X PUT "user/starred/navi-crwn/$REPO" >/dev/null 2>&1 && ok "Starred. Thank you!" || { warn "Could not star it; opening the page instead."; open_url "$url"; }
    else
      open_url "$url"
    fi
  fi
  say "   ${D}GitHub: $url${Z}"
}

# Run a step, show it, stop with a clear message when it fails.
step() { local msg="$1"; shift; printf ' %s…%s %s\n' "$D" "$Z" "$msg"; if [ "$DRY" = 1 ]; then say "   (dry run) $*"; return 0; fi; "$@" || die "Step failed: $msg"; }

common_usage() {
cat <<USAGE
Options:
  -y, --yes             No questions: use the defaults and any flags below
      --dir DIR         Install into DIR (default: this folder, or ~/$SLUG when run from a download)
      --name NAME       Name of your site, shown in the pages
      --url URL         Public address (default http://localhost:PORT)
      --port N          Port for the built-in server (default $PORT_DEFAULT)
      --run MODE        $RUN_MODES
      --hub MODE        existing | new$HUB_NOTE
      --hub-url URL     Address of the HOP ID hub (with --hub existing)
      --hub-secret S    Shared app secret (or set HOP_SSO_SECRET in the environment)
      --star / --no-star
      --dry-run         Show the steps without running them
  -h, --help
USAGE
}
# HOP family: an app that still runs on its own (installed before every app came with the hub) keeps working
# and updating. Say so, and offer to join a hub (install.sh asks the rest and keeps .env and the data).
hop_join_offer() {
  grep -qE "^$HUB_KEY=.+" .env 2>/dev/null && return 0
  say ""
  warn "This $APP runs on its own, without a HOP hub. It keeps working and updating."
  say "  New installs always come with the HOP hub (one HOP ID for every app), and the admin tools of every app are in"
  say "  Imperium, which needs the hub. To join one:  ./install.sh --hub existing --hub-dir /path/to/the/hub   (or --hub new)"
  if [ "$YES" = 0 ] && [ "$INTERACTIVE" = 1 ] && [ "$DRY" = 0 ] && [ -z "${NO_FAMILY:-}" ] && confirm "Join a HOP hub now?" n; then
    exec bash ./install.sh
  fi
}
main() {
# ---------------------------------------------------------------------------
# Update FileHop (Go): backup, new code, rebuild.
# ---------------------------------------------------------------------------
FORCE=0; NOBACKUP=0
while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) YES=1 ;; --dry-run) DRY=1 ;; --force) FORCE=1 ;; --no-backup) NOBACKUP=1 ;;
    -h|--help) say "Usage: ./update.sh [--yes] [--force] [--no-backup] [--dry-run]"; say ""; say "  --no-backup   update even when the database cannot be copied first (make your own copy)"; exit 0 ;;
    *) bad "Unknown option: $1"; exit 2 ;;
  esac; shift
done
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
cd "$SELF_DIR"
[ -f go.mod ] && [ -f .env ] || die "Run this in the folder where FileHop is installed (go.mod and .env not both found)."
have git && [ -d .git ] || die "This folder is not a git clone, so it cannot update itself. Download the new version and run ./install.sh again."
DOCKER=0; [ -f compose.local.yml ] && DOCKER=1
[ "$DOCKER" = 0 ] && ! have go && die "Go is not installed (needed to rebuild)."

hdr "Updating FileHop"
BEFORE="$(git describe --tags --always 2>/dev/null || git rev-parse --short HEAD)"
if [ -n "$(git status --porcelain --untracked-files=no)" ] && [ "$FORCE" = 0 ]; then
  git status --short --untracked-files=no | head -10
  die "You changed files here (listed above). Commit or stash them, or run ./update.sh --force."
fi
confirm "Update now? (a copy of the database is saved first)" y || { say "Nothing was changed."; exit 0; }

# Where the database of the install in folder $1 is on this computer. In docker the .env has the path inside the
# container, and the file is in the folder that compose.local.yml mounts there. Without that file /data/... is kept as
# it stands: it may be a real folder here, but when no database is in it, nobody can say that there is none.
find_db() {
  local mnt; DB_UNSURE=0
  FOUND_DB="$(get_env "$1/.env" FILEHOP_DB)" || FOUND_DB=""
  if [ -z "$FOUND_DB" ]; then if [ -f "$1/compose.local.yml" ]; then FOUND_DB=/data/filehop.db; else FOUND_DB=filehop.db; fi; fi   # the server's own defaults
  case "$FOUND_DB" in /data/*)
    mnt="$(sed -n 's#.*"\(.*\):/data".*#\1#p' "$1/compose.local.yml" 2>/dev/null | head -1)" || mnt=""
    if [ -n "$mnt" ]; then FOUND_DB="$mnt/${FOUND_DB#/data/}"; else DB_UNSURE=1; fi ;;
  esac
  case "$FOUND_DB" in /*) ;; *) FOUND_DB="$1/${FOUND_DB#./}" ;; esac
}
# Only a folder that can be looked into, and that is surely the right one, can show that there is no database yet.
no_db_yet() { [ "$DB_UNSURE" = 0 ] && [ -d "$(dirname "$1")" ] && [ -x "$(dirname "$1")" ]; }
find_db "$SELF_DIR"; DBF="$FOUND_DB"
no_backup() {
  # $1 = what is missing. Without a copy only a person at the keyboard may say "go on".
  warn "$1"
  if [ "$NOBACKUP" = 1 ]; then warn "Going on without a database copy (--no-backup)."; return 0; fi
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then die "No database copy could be made, so nothing was changed. Make one yourself and run this again, or run ./update.sh --no-backup to continue without it."; fi
  confirm "Continue without a database copy?" n || { say "Nothing was changed."; exit 0; }
}
backup_sqlite() {
  local dbf="$1" out why; out="backups/filehop-$(date +%Y%m%d-%H%M%S).db"
  if ! { mkdir -p backups && chmod 700 backups; }; then no_backup "The folder backups/ cannot be written."; return 0; fi
  # The copy holds the sign-ins of everybody here: private to this user (umask), also while it is written.
  if have sqlite3; then
    if ! why="$(umask 077; sqlite3 "$dbf" ".backup '$out'" 2>&1)"; then rm -f "$out" "$out"-*; no_backup "Copying the database failed: ${why:-sqlite3 gave no reason}"; return 0; fi
    if [ "$(sqlite3 "$out" 'PRAGMA integrity_check;' 2>/dev/null)" != ok ]; then rm -f "$out" "$out"-*; no_backup "The database copy did not pass its integrity check."; return 0; fi
  else
    # the newest changes are in the -wal file until SQLite folds them in: the copy needs both, under the same name
    warn "sqlite3 is not installed, so this is a plain file copy: best done while FileHop is stopped."
    if ! why="$(umask 077; { cp "$dbf" "$out" && { [ ! -f "$dbf-wal" ] || cp "$dbf-wal" "$out-wal"; }; } 2>&1)"; then rm -f "$out" "$out"-*; no_backup "Copying the database failed: $why"; return 0; fi
  fi
  ok "Database copied to $out"
}
if [ "$DRY" = 1 ]; then say "   (dry run) database copy skipped"
elif [ "$NOBACKUP" = 1 ]; then no_backup "Database copy skipped."
elif [ -f "$DBF" ]; then backup_sqlite "$DBF"
elif no_db_yet "$DBF"; then warn "There is no database at $DBF yet, so there is nothing to copy."
elif [ "$DB_UNSURE" = 1 ]; then no_backup "The .env says the database is $DBF, but it is not there. If that is a path inside a container, compose.local.yml does not say which folder it is on this computer."
else no_backup "The database at $DBF cannot be reached from here (another user's folder?)."
fi

git symbolic-ref -q HEAD >/dev/null || die "This checkout is not on a branch. Run:  git checkout main  and try again."
step "Fetching the new version" git pull --ff-only
VERSION="$(git describe --tags --always --dirty 2>/dev/null || echo dev)"
if [ "$DOCKER" = 1 ]; then
  if [ "$DRY" = 0 ]; then   # the version the program shows is a line in this file
    sed 's#^\( *VERSION: \).*#\1"'"$VERSION"'"#' compose.local.yml >compose.local.yml.new && cat compose.local.yml.new >compose.local.yml; rm -f compose.local.yml.new
  fi
  step "Rebuilding and restarting (docker)" docker compose -f compose.local.yml up -d --build
  # the old container answers until the new one is there: ask which version it is
  P="$(sed -n 's#^ *- *"\{0,1\}[0-9.]*:\{0,1\}\([0-9]\{1,\}\):8080"\{0,1\} *$#\1#p' compose.local.yml | head -1)"
  if [ "$DRY" = 0 ] && [ -n "$P" ] && have curl; then
    NEW=0; for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      if curl -fsS "http://127.0.0.1:$P/api/v1/me" 2>/dev/null | grep -F "\"version\":\"$VERSION\"" >/dev/null; then NEW=1; break; fi
      sleep "${HOP_WAIT:-2}"
    done
    if [ "$NEW" = 1 ]; then ok "The new version answers on port $P"
    else warn "The new version does not answer on port $P yet. What it says:  docker compose -f compose.local.yml logs"; fi
  fi
else
  step "Installing the browser app's packages" npm ci --no-audit --no-fund
  step "Building the browser app" npm run build
  step "Rebuilding" env CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o bin/filehop ./cmd/filehop
fi
AFTER="$(git describe --tags --always 2>/dev/null || git rev-parse --short HEAD)"
hdr "Done"
ok "FileHop updated: $BEFORE → $AFTER"
if [ "$DOCKER" = 0 ]; then
  P="$(get_env .env FILEHOP_ADDR)"; P="${P##*:}"
  if have systemctl && systemctl is-active --quiet filehop 2>/dev/null; then warn "The service still runs the old program. Restart it:  sudo systemctl restart filehop"
  elif ! port_free "${P:-8095}"; then warn "Port ${P:-8095} is in use. If that is this FileHop, it still runs the old program: stop it (Ctrl+C) and start it again with ./start.sh"
  else say "  Start it with ./start.sh"; fi
fi

hop_join_offer
}
main "$@"; exit $?
