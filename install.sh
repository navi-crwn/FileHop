#!/usr/bin/env bash
# FileHop: one-command installer. Run it from a clone, or straight from GitHub:
#   curl -fsSL https://raw.githubusercontent.com/navi-crwn/FileHop/main/install.sh | bash
# Add --yes to take every default. --help lists the options.
APP='FileHop'; HOP_SLUG='filehop'; SHARES_DB=0; HUB_KEY='FILEHOP_SSO_URL'; SLUG='filehop'; REPO='FileHop'; PORT_DEFAULT=8095
# What changes when an app that ran on its own joins a hub (shown before it does).
JOIN_NOTE='FileHop has no accounts of its own, so nothing is lost: people can then also sign in with HOP ID.'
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
# PHP_BIN: the PHP that runs the hub's artisan, chosen as the hub installer does: PHP_BIN from the
# environment, else php8.3 when it is installed, else php.
if [ -z "${PHP_BIN:-}" ]; then if have php8.3; then PHP_BIN=php8.3; else PHP_BIN=php; fi; fi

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
      --hub MODE        new (install the HOP hub with this app; default) | existing (join a hub you run)
      --hub-dir DIR     The hub's folder on this computer (existing: join it; new: install it there)
      --hub-url URL     The hub's address, when it is on another computer (with --hub existing)
      --hub-secret S    This app's secret at that hub (or set HOP_SSO_SECRET in the environment)
      --hub-port N      Port of a new hub (default: the first free one from 8000)
      --apps LIST       Afterwards also install these HOP apps (comma list, e.g. pixelhop,notehop; "all")
      --star / --no-star
      --dry-run         Show the steps without running them
  -h, --help
USAGE
}
# ---------------------------------------------------------------------------
# HOP family (the same in every app installer): every app installs together with the HOP hub (HEL.ink,
# HOP ID) and signs people in through it. Two choices: join a hub that runs already, or install the hub
# with this app (and, if you like, pick more apps). There is no "standalone" any more.
# Each installer sets HOP_SLUG (its name at the hub), SHARES_DB (1: keeps its data in the hub's database)
# and, for an app that used to run on its own, HUB_KEY (its .env key for the hub address) and JOIN_NOTE.
# ---------------------------------------------------------------------------
HOP_GIT="${HOP_GIT_BASE:-https://github.com/navi-crwn}"
hub_standalone_gone() {
  bad "--hub standalone is not supported any more."
  {
    say "  Every HOP app now installs together with the HOP hub (HEL.ink): one HOP ID account for every app,"
    say "  and one place to switch apps on and off. Choose one of these instead:"
    say "    --hub new        install the hub next to $APP (all on this computer; a minute more)"
    say "    --hub existing   join a hub you already run: --hub-dir DIR (same computer) or --hub-url URL --hub-secret S"
    say "  An $APP that already runs on its own keeps running: its ./update.sh updates it and offers to join a hub."
  } >&2
  exit 2
}
hub_secret_prompt() {
  if [ "$SHARES_DB" = 1 ] || [ "$HOP_SLUG" = pixelhop ]; then echo "The hub's shared secret (HOP_SSO_SECRET in the hub's .env, hidden)?"
  else echo "The secret of $APP at the hub (hidden; the hub's Admin → Apps page gives it when you add $APP)?"; fi
}
hub_questions() {
  [ "$HUB" = standalone ] && hub_standalone_gone
  # A hub folder given on the command line without --hub: join it when it is installed, else install it there.
  if [ -z "$HUB" ] && [ -n "$HUB_DIR" ]; then if [ -f "$HUB_DIR/.env" ]; then HUB=existing; else HUB=new; fi; fi
  say ""
  say "  ${B}Accounts (HOP ID).${Z} $APP signs people in with the HOP hub (HEL.ink): one account for every HOP app."
  say "    existing  = join a HOP hub I already run"
  say "    new       = install the HOP hub together with $APP now (you can pick more HOP apps after)"
  choose HUB "Which one?" new existing new
  case "$HUB" in
    existing)
      ask HUB_DIR "The hub's folder, if the hub is on this computer (press Enter if it is on another one)?" ""
      case "$HUB_DIR" in "~"*) HUB_DIR="$HOME${HUB_DIR#\~}" ;; esac
      if [ -n "$HUB_DIR" ]; then
        [ -f "$HUB_DIR/artisan" ] && [ -f "$HUB_DIR/.env" ] || die "No installed hub in $HUB_DIR (artisan and .env not both there)."
        HUB_DIR="$(cd "$HUB_DIR" && pwd)"
        HUB_URL="$(get_env "$HUB_DIR/.env" APP_URL)"; HUB_URL="${HUB_URL%/}"
        say "  ${D}Hub: $HUB_URL ($HUB_DIR). $APP adds itself there.${Z}"
      else
        [ "$SHARES_DB" = 1 ] && say "  ${D}$APP keeps its data in the hub's database: from another computer that is the hub's MySQL/MariaDB database (asked next).${Z}"
        ask HUB_URL "Address of the hub (e.g. https://hub.example.com)?" ""
        [ -n "$HUB_URL" ] || die "The hub's address is needed (--hub-url), or its folder on this computer (--hub-dir)."
        HUB_URL="${HUB_URL%/}"
        [ -n "$HUB_SECRET" ] || ask_secret HUB_SECRET "$(hub_secret_prompt)"
        if [ "${#HUB_SECRET}" -lt 32 ]; then
          bad "The secret must be at least 32 characters."
          say "  ${D}Get it at the hub: Admin → Apps → Add $APP (it shows the secret once), or on the hub's computer:${Z}" >&2
          say "    php artisan hop:app-add $HOP_SLUG --url $URL" >&2
          exit 1
        fi
      fi ;;
    new)
      ask HUB_DIR "Install the hub into which folder?" "$(dirname "$DIR")/hel-hub"
      case "$HUB_DIR" in "~"*) HUB_DIR="$HOME${HUB_DIR#\~}" ;; esac ;;
  esac
}
# Before an app that ran on its own joins a hub: say what changes, keep a copy of its database.
hub_join_check() {
  [ -n "${HUB_KEY:-}" ] && [ -f "$DIR/.env" ] || return 0
  grep -qE "^${HUB_KEY}=.+" "$DIR/.env" 2>/dev/null && return 0
  say ""
  warn "This $APP runs on its own today. Joining a hub changes how people sign in:"
  printf '%s\n' "$JOIN_NOTE" | sed 's/^/     /' >&2
  confirm "Join the hub now?" y || { say "Nothing was changed."; exit 0; }
  JOINING=1
}
hub_join_backup() {
  [ "${JOINING:-0}" = 1 ] && [ "$DRY" = 0 ] && [ -n "${JOIN_DB:-}" ] || return 0
  if [ ! -f "$JOIN_DB" ]; then
    # never started: nothing to copy. A folder this account cannot look into is another matter.
    if no_db_yet "$JOIN_DB"; then warn "There is no database at $JOIN_DB yet, so there is nothing to copy."; return 0; fi
    die "The database at $JOIN_DB cannot be reached from here, so it cannot be copied first. $APP did not join the hub."
  fi
  local out; out="backups/$HOP_SLUG-before-hub-$(date +%Y%m%d-%H%M%S).db"
  # without a copy there is no way back, so a failed one stops here (the -wal file holds what was saved last)
  if ! (
    umask 077; mkdir -p backups && chmod 700 backups || exit 1
    if have sqlite3; then sqlite3 "$JOIN_DB" ".backup '$out'" && [ "$(sqlite3 "$out" 'PRAGMA integrity_check;' 2>/dev/null)" = ok ]
    else cp "$JOIN_DB" "$out" && { [ ! -f "$JOIN_DB-wal" ] || cp "$JOIN_DB-wal" "$out-wal"; }; fi
  ); then rm -f "$out" "$out"-*; die "The database could not be copied (see above), so $APP did not join the hub. Free some space or check the permissions of $JOIN_DB, then run this again."; fi
  ok "Database copied to $out before joining the hub"
}
# HUB=new: install the hub (or use the one that is there), without its own app checklist.
hub_install_new() {
  hdr "Installing the hub first (HEL.ink)"
  if [ -f "$HUB_DIR/.env" ] && [ -f "$HUB_DIR/artisan" ]; then
    HUB_URL="$(get_env "$HUB_DIR/.env" APP_URL)"; HUB_URL="${HUB_URL%/}"
    ok "A hub is already installed in $HUB_DIR ($HUB_URL): using it"
  else
    if [ -z "$HUB_PORT" ]; then HUB_PORT="$(free_port 8000)"; [ "$HUB_PORT" = "$PORT" ] && HUB_PORT="$(free_port $((PORT + 1)))"; fi
    HUB_URL="http://localhost:$HUB_PORT"
    [ -f "$HUB_DIR/artisan" ] || step "Downloading HEL.ink into $HUB_DIR" git clone --depth 1 "$HOP_GIT/HEL.ink.git" "$HUB_DIR"
    NO_FAMILY=1 step "Installing the hub (needs PHP, Composer and Node)" bash "$HUB_DIR/install.sh" --yes --no-star --dir "$HUB_DIR" --name "HOP" --url "$HUB_URL" --port "$HUB_PORT" --db sqlite ${ADMIN:+--admin "$ADMIN"}
  fi
  [ "$DRY" = 1 ] || HUB_DIR="$(cd "$HUB_DIR" && pwd)"
}
# With the hub on this computer: add this app there (php artisan hop:app-add: registry row, secret, the hub's
# .env, family.list) and take the secret it answers with. Replaces the tinker lines of older installers.
hub_register() {
  [ -n "$HUB_DIR" ] || return 0
  local here; here="$(pwd)"
  if [ "$DRY" = 1 ]; then say "   (dry run) cd $(q "$HUB_DIR") && $PHP_BIN artisan hop:app-add $HOP_SLUG --url $URL --dir $(q "$here") --port $PORT --print-secret"; return 0; fi
  have "$PHP_BIN" || die "PHP ($PHP_BIN) is needed to add $APP to the hub in $HUB_DIR."
  (cd "$HUB_DIR" && "$PHP_BIN" artisan list --raw 2>/dev/null | grep '^hop:app-add ' >/dev/null) \
    || die "The hub in $HUB_DIR is too old to add apps by itself. Update it first:  cd $(q "$HUB_DIR") && ./update.sh   (then run this again)"
  local s
  s="$(cd "$HUB_DIR" && "$PHP_BIN" artisan hop:app-add "$HOP_SLUG" --url "$URL" --dir "$here" --port "$PORT" --print-secret)" \
    || die "Could not add $APP to the hub in $HUB_DIR (see above)."
  s="$(printf '%s\n' "$s" | tail -n 1)"
  [ "${#s}" -ge 32 ] || die "The hub gave no usable secret for $APP."
  HUB_SECRET="$s"
  ok "Added $APP to the hub ($HUB_URL)"
}
# LinkHop and BioHop: the database settings of the hub, whose database they share.
hub_db_from_hub() {
  [ -n "$HUB_DIR" ] && [ -f "$HUB_DIR/.env" ] || return 0
  DB="$(get_env "$HUB_DIR/.env" DB_CONNECTION)"
  case "$DB" in
    sqlite) DB_PATH="$(get_env "$HUB_DIR/.env" DB_DATABASE)"; [ -n "$DB_PATH" ] || DB_PATH="$HUB_DIR/database/database.sqlite"
            case "$DB_PATH" in /*) ;; *) DB_PATH="$HUB_DIR/$DB_PATH" ;; esac ;;
    mysql|mariadb) DB=mysql; DB_HOST="$(get_env "$HUB_DIR/.env" DB_HOST)"; DB_PORT="$(get_env "$HUB_DIR/.env" DB_PORT)"; DB_NAME="$(get_env "$HUB_DIR/.env" DB_DATABASE)"
                   DB_USER="$(get_env "$HUB_DIR/.env" DB_USERNAME)"; DB_PASS="$(get_env "$HUB_DIR/.env" DB_PASSWORD)" ;;
    *) die "The hub in $HUB_DIR uses a database $APP does not know ('$DB')." ;;
  esac
}
# LinkHop and BioHop: after the migrations, the hub's tables must be there, or every page would be an error.
hub_db_check() {
  [ "$SHARES_DB" = 1 ] && [ "$DRY" = 0 ] || return 0
  local c f
  c="$(get_env .env DB_CONNECTION)"; f="$(get_env .env DB_DATABASE)"
  if [ "$c" = sqlite ]; then
    "$PHP_BIN" -r '$p = new PDO("sqlite:".$argv[1]); foreach (["users", "sessions", "apps"] as $t) { $p->query("select 1 from $t limit 1"); }' "$f" >/dev/null 2>&1 && return 0
  else
    P="$(get_env .env DB_PASSWORD)" "$PHP_BIN" -r '$p = new PDO("mysql:host=".$argv[1].";port=".$argv[2].";dbname=".$argv[3], $argv[4], getenv("P")); foreach (["users", "sessions", "apps"] as $t) { $p->query("select 1 from $t limit 1"); }' \
      "$(get_env .env DB_HOST)" "$(get_env .env DB_PORT)" "$f" "$(get_env .env DB_USERNAME)" >/dev/null 2>&1 && return 0
  fi
  bad "$APP is not installed: its database ($f) is not the hub's (no users, sessions or apps table in it)."
  say "  $APP keeps its data in the hub's database. Run this again with the hub's folder (same computer):" >&2
  say "    ./install.sh --hub existing --hub-dir /path/to/the/hub" >&2
  say "  or, from another computer, the hub's MySQL/MariaDB details (--db mysql --db-host … --db-name …)." >&2
  exit 1
}
# LinkHop and BioHop with the hub on this computer: the database keys of .env are the hub's, also in a kept .env.
hub_db_to_env() {
  [ "$SHARES_DB" = 1 ] && [ -n "$HUB_DIR" ] && [ "$DRY" = 0 ] || return 0
  set_env .env DB_CONNECTION "$DB"
  if [ "$DB" = sqlite ]; then set_env .env DB_DATABASE "$DB_PATH"
  else set_env .env DB_HOST "$DB_HOST"; set_env .env DB_PORT "$DB_PORT"; set_env .env DB_DATABASE "$DB_NAME"; set_env .env DB_USERNAME "$DB_USER"; set_env .env DB_PASSWORD "$DB_PASS"; fi
}
hub_closing() {
  if [ -n "$HUB_DIR" ]; then
    say "  ${B}Start the hub and every app:${Z}  $(q "$HUB_DIR/start-all.sh")     (sign in at $HUB_URL${ADMIN:+ with $ADMIN}, then open $APP)"
  else
    say "  ${B}At the hub ($HUB_URL):${Z} $APP must be added there once, if that is not done yet: the hub's Admin → Apps page, or on the hub's computer:"
    say "    php artisan hop:app-add $HOP_SLUG --url $URL"
  fi
  say "  ${B}Admin tools:${Z} $APP is managed (users, reports, settings) in Imperium, the HOP admin panel."
  if [ -n "$HUB_DIR" ]; then say "    Install it with:  $(q "$HUB_DIR/install-family.sh") --add imperium"; else say "    See https://github.com/navi-crwn/Imperium"; fi
}
# HUB=new (or --apps): offer the family checklist to install more HOP apps next to this one.
hub_offer_family() {
  [ -z "${NO_FAMILY:-}" ] && [ -n "$HUB_DIR" ] && [ -f "$HUB_DIR/install-family.sh" ] || return 0
  local f; f=(--hub-dir "$HUB_DIR" --dir "$(dirname "$(pwd)")" --no-star)
  [ "$YES" = 1 ] && f+=(--yes); [ "$DRY" = 1 ] && f+=(--dry-run)
  if [ "$APPS_SET" = 1 ]; then
    hdr "More HOP apps"
    bash "$HUB_DIR/install-family.sh" "${f[@]}" --apps "$APPS" || warn "Not every app was installed (see above): $(q "$HUB_DIR/install-family.sh") --add APP"
  elif [ "$HUB" = new ] && [ "$YES" = 0 ] && [ "$INTERACTIVE" = 1 ]; then
    if confirm "Install other HOP apps next to $APP now? (you get a checklist)" n; then
      bash "$HUB_DIR/install-family.sh" "${f[@]}" || warn "Not every app was installed (see above): $(q "$HUB_DIR/install-family.sh") --add APP"
    else
      say "  ${D}Later: $(q "$HUB_DIR/install-family.sh") --add APP${Z}"
    fi
  fi
}

main() {
# ---------------------------------------------------------------------------
# Install FileHop (a single Go program + one SQLite file). Safe to run again: it
# never overwrites an existing .env without asking, and never deletes anything.
# ---------------------------------------------------------------------------
claim_tty "$@"
SELF="${BASH_SOURCE[0]:-$0}"
SELF_DIR="$(cd "$(dirname "$SELF")" 2>/dev/null && pwd || pwd)"
DIR=''; NAME=''; URL=''; PORT=''; RUN=''; HUB=''; HUB_URL=''; HUB_SECRET="${HOP_SSO_SECRET:-}"; HUB_DIR=''; HUB_PORT=''; APPS=''; APPS_SET=0; JOINING=0; ADMIN=''; DATA=''
RUN_MODES='foreground (start.sh, default) | systemd (prints the unit and the commands) | docker (compose file) | none'
HUB_NOTE=''

usage() { say "Usage: ./install.sh [options]"; say ""; common_usage; say "      --data DIR          Where the database lives (default <folder>/data)"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --dir|--name|--url|--port|--run|--hub|--hub-*|--data|--apps)
      case "${2:-}" in ''|--*) bad "$1 needs a value"; usage; exit 2 ;; esac ;;
  esac
  case "$1" in
    -y|--yes) YES=1 ;; --dry-run) DRY=1 ;; --star) STAR=yes ;; --no-star) STAR=no ;;
    --dir) DIR="$2"; shift ;; --name) NAME="$2"; shift ;; --url) URL="$2"; shift ;; --port) PORT="$2"; shift ;;
    --run) RUN="$2"; shift ;; --hub) HUB="$2"; shift ;; --hub-url) HUB_URL="$2"; shift ;; --hub-secret) HUB_SECRET="$2"; shift ;;
    --data) DATA="$2"; shift ;; --hub-dir) HUB_DIR="$2"; shift ;; --hub-port) HUB_PORT="$2"; shift ;; --apps) APPS="$2"; APPS_SET=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) bad "Unknown option: $1"; usage; exit 2 ;;
  esac; shift
done

say "${B}FileHop${Z} installer"
say "${D}Free and open source. Nothing is sent anywhere; this script only runs on your machine.${Z}"
[ "$(id -u)" = 0 ] && warn "You are running as root. Not needed: the program and its files work as a normal user."

# --- 1. Checks ---------------------------------------------------------------
hdr "Checking this computer"
PROBLEMS=0
need() { bad "$1"; say "     ${D}$2${Z}"; PROBLEMS=$((PROBLEMS + 1)); }
GOWANT="$(sed -n 's/^go \([0-9.]*\).*/\1/p' "$SELF_DIR/go.mod" 2>/dev/null | head -1 || true)"; GOWANT="${GOWANT:-1.27}"
HAVE_GO=0; HAVE_DOCKER=0
if have go; then
  GOV="$(go env GOVERSION 2>/dev/null | sed 's/^go//')"
  if version_ge "${GOV:-0}" "$GOWANT"; then ok "Go $GOV"; HAVE_GO=1; else warn "Go $GOV is older than $GOWANT; Go can fetch the right version itself (GOTOOLCHAIN=auto, default) when it has internet."; HAVE_GO=1; fi
fi
if have docker && docker info >/dev/null 2>&1; then ok "Docker"; HAVE_DOCKER=1; fi
HAVE_NODE=0
if have node && have npm; then
  NODEV="$(node -v | sed 's/^v//')"
  if version_ge "$NODEV" 20.19; then ok "Node $NODEV"; HAVE_NODE=1; else warn "Node $NODEV is older than 20.19 (the browser app's build needs it)"; fi
fi
[ "$HAVE_GO" = 0 ] && [ "$HAVE_DOCKER" = 0 ] && need "Neither Go nor Docker is installed" "Install Go (https://go.dev/dl, macOS: brew install go) or Docker (https://docs.docker.com/get-docker)"
have git && ok "git" || warn "git is not installed (only needed to download or update FileHop)"
have curl && ok "curl" || warn "curl is not installed (only used for the self-test at the end)"
FREE="$(disk_free_mb "$SELF_DIR")"; [ "${FREE:-0}" -ge 700 ] 2>/dev/null && ok "Disk: ${FREE} MB free" || warn "Less than 700 MB free (${FREE:-?} MB)"
[ "$PROBLEMS" -gt 0 ] && die "$PROBLEMS thing(s) to fix first (see above). Run this again when done; it is safe to repeat."

# --- 2. Questions ------------------------------------------------------------
hdr "A few questions (press Enter for the suggestion)"
if [ -f "$SELF_DIR/go.mod" ] && [ -z "$DIR" ]; then DIR="$SELF_DIR"; fi
ask DIR "Install into which folder?" "$HOME/filehop"
full_path() { local p="$1"; case "$p" in "~"*) p="$HOME${p#\~}" ;; /*) ;; *) p="$(pwd)/${p#./}" ;; esac; printf '%s\n' "${p%/}"; }
DIR="$(full_path "$DIR")"; [ -z "$DATA" ] || DATA="$(full_path "$DATA")"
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
# Run again over an install: what is there stays (port, address, database, hub, way to run) unless a flag says
# otherwise. A new hub or an empty database next to the old one would leave everybody without their account.
OLD_DB=''; OLD_PORT=''; OLD_URL=''; OLD_RUN=''; OLD_HUB=''; OLD_BIND=''; DB_NAME=filehop.db; DATA_DEFAULT="$DIR/data"
if [ -f "$DIR/.env" ]; then
  if [ -f "$DIR/compose.local.yml" ]; then
    OLD_RUN=docker
    OLD_PORT="$(sed -n 's/^ *- *"\{0,1\}\([^" ]*:\)\{0,1\}\([0-9][0-9]*\):8080"\{0,1\} *$/\2/p' "$DIR/compose.local.yml" | head -1)"
  else
    OLD_RUN=foreground; [ -f "$DIR/deploy/generated/filehop.service" ] && OLD_RUN=systemd
    OLD_BIND="$(get_env "$DIR/.env" FILEHOP_ADDR)"; OLD_BIND="${OLD_BIND:-127.0.0.1:8095}"; OLD_PORT="${OLD_BIND##*:}"; OLD_BIND="${OLD_BIND%:*}"
  fi
  case "$OLD_PORT" in *[!0-9]*) OLD_PORT='' ;; esac
  OLD_URL="$(get_env "$DIR/.env" FILEHOP_BASE_URL)"; OLD_URL="${OLD_URL%/}"
  find_db "$DIR"; OLD_DB="$FOUND_DB"; DB_NAME="${OLD_DB##*/}"
  if [ "$DB_UNSURE" = 1 ] && [ ! -f "$OLD_DB" ]; then
    # a container's path, and no compose.local.yml that says which folder it was: the one named now, or this script's own choice
    if [ -n "$DATA" ]; then OLD_DB="$DATA/$DB_NAME"; DB_UNSURE=0
    elif [ -f "$DIR/data/$DB_NAME" ]; then OLD_DB="$DIR/data/$DB_NAME"; DB_UNSURE=0
    else
      warn "The .env says the database is $OLD_DB, a path inside a container, and nothing here says which folder that is on this computer."
      if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then die "Say it with --data DIR (for a first start with an empty database: --data $DIR/data)."; fi
      OLD_DB=''
    fi
  fi
  # Every install here has made its database already (in Docker the first start does). When it is not there, a disk may be
  # missing: an empty one in its place would take over from then on.
  if [ -n "$OLD_DB" ] && [ -z "$DATA" ] && [ ! -f "$OLD_DB" ] && { [ "$OLD_RUN" != docker ] || [ ! -d "$(dirname "$OLD_DB")" ]; }; then
    warn "The database of this FileHop is not there, or this account cannot read it: $OLD_DB"
    say "  Is it on a disk that is not connected? Then connect it and run this again." >&2
    if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then die "Nothing was changed. To start with an empty database on purpose, say where: --data $(q "$(dirname "$OLD_DB")")"; fi
    confirm "Start with an empty database there?" n || { say "Nothing was changed."; exit 0; }
  fi
  if [ -n "$OLD_DB" ]; then DATA_DEFAULT="$(dirname "$OLD_DB")"; fi
  say "  ${D}FileHop is installed here already: what you do not change stays as it is.${Z}"
  OLD_HUB="$(get_env "$DIR/.env" FILEHOP_SSO_URL)"
  if [ -n "$OLD_HUB" ] && [ -z "$HUB_DIR$HUB_URL" ] && { [ -z "$HUB" ] || [ "$HUB" = existing ]; }; then
    HUB=existing; HUB_DIR="$(get_env "$DIR/.env" HOP_HUB_DIR)"
    if [ -z "$HUB_DIR" ] || [ ! -f "$HUB_DIR/artisan" ] || [ ! -f "$HUB_DIR/.env" ]; then
      HUB_DIR=''; HUB_URL="$OLD_HUB"; HUB_SECRET="${HUB_SECRET:-$(get_env "$DIR/.env" FILEHOP_SSO_SECRET)}"
    fi
    say "  ${D}Keeping the hub from the existing .env: $OLD_HUB (--hub changes it)${Z}"
  fi
fi
PORT_SAID="$PORT"
ask PORT "Port?" "${OLD_PORT:-$(free_port 8095)}"
case "$PORT" in ''|*[!0-9]*) die "Port must be a number" ;; esac
PORT_BUSY=0; port_free "$PORT" || PORT_BUSY=1
if [ "$PORT_BUSY" = 1 ] && [ "$PORT" != "$OLD_PORT" ]; then warn "Port $PORT is in use right now; pick another with --port."; fi
if [ -z "$URL" ] && [ -n "$OLD_URL" ]; then
  URL="$OLD_URL"
  if [ -n "$OLD_PORT" ]; then case "$URL" in "http://localhost:$OLD_PORT"|"http://127.0.0.1:$OLD_PORT") URL="${URL%:*}:$PORT" ;; esac; fi   # it names the port
  say "  ${D}Keeping the address from the existing .env: $URL${Z}"
fi
ask URL "Public address of FileHop (https://... if it will be on the internet)?" "http://localhost:$PORT"
URL="${URL%/}"
ask DATA "Where should the database live (sign-ins only; files never reach the server)?" "$DATA_DEFAULT"
DATA="$(full_path "$DATA")"
if [ -f "$DIR/.env" ] && [ -z "$OLD_DB" ]; then OLD_DB="$DATA/$DB_NAME"; DB_UNSURE=0; fi   # now somebody said where it is
if [ -n "$OLD_DB" ] && [ -f "$OLD_DB" ] && [ ! -f "$DATA/$DB_NAME" ]; then
  warn "This FileHop keeps its sign-ins in $OLD_DB, and there is no database in $DATA."
  say "  To take them along: stop FileHop, move $DB_NAME (with $DB_NAME-wal and $DB_NAME-shm, when they are there) to $DATA, and run this again." >&2
  if [ "$YES" = 1 ] || [ "$INTERACTIVE" = 0 ]; then die "Nothing was changed."; fi
  confirm "Start with an empty database in $DATA?" n || { say "Nothing was changed."; exit 0; }
fi
hub_questions
hub_join_check   # an install that ran on its own: say what changes when it joins
JOIN_DB=""; if [ "$JOINING" = 1 ]; then JOIN_DB="$OLD_DB"; fi
choose RUN "How will it run?" "${OLD_RUN:-foreground}" foreground systemd docker none
if [ "$RUN" = docker ]; then case "$DATA" in *[\"\$\\:]*) die "Docker cannot use a data folder with : \" \$ or \\ in its name: $DATA" ;; esac; fi
if [ "$RUN" = docker ] && [ "$HAVE_DOCKER" = 0 ]; then die "Docker is not available here. Choose foreground or systemd, or install Docker."; fi
if [ "$RUN" != docker ] && [ "$HAVE_GO" = 0 ]; then die "Go is not installed: choose docker as the way to run it, or install Go."; fi
if [ "$RUN" != docker ] && [ "$HAVE_NODE" = 0 ]; then die "Node 20.19+ with npm is needed to build the browser app: install it (https://nodejs.org), or choose docker."; fi

# --- 3. Summary --------------------------------------------------------------
hdr "Summary"
say "  Folder      $DIR"
say "  Address     $URL   (port $PORT)"
say "  Data        $DATA"
say "  Accounts    $([ "$HUB" = new ] && echo "HOP ID from a new hub in $HUB_DIR" || echo "HOP ID from the hub ${HUB_URL:-in $HUB_DIR}")"
if [ -n "$OLD_HUB" ] && [ "$HUB_URL" != "$OLD_HUB" ]; then say "              ${Y}until now: the hub $OLD_HUB${Z}"; fi
say "  Run         $RUN"
confirm "Install now?" y || { say "Nothing was changed."; exit 0; }
[ "$DRY" = 1 ] && say "${Y}Dry run: nothing below is executed.${Z}"

# --- 4. Get the code (when run from a download) ---------------------------------
if [ ! -f "$DIR/go.mod" ]; then
  have git || die "git is needed to download FileHop"
  step "Downloading FileHop into $DIR" git clone --depth 1 "$HOP_GIT"/FileHop.git "$DIR"
fi
if ! cd "$DIR" 2>/dev/null; then
  # A dry run of a fresh install has nothing downloaded: show the remaining steps anyway.
  if [ "$DRY" = 1 ]; then say "   (dry run) the steps below run in $DIR once it is downloaded"; else die "Cannot enter $DIR"; fi
fi

# --- 5. The hub ---------------------------------------------------------------------
hub_join_backup   # first, so that a failed copy leaves the hub and this app as they were
if [ "$HUB" = new ]; then
  hub_install_new
  hdr "Back to $APP"
fi
hub_register   # with the hub on this computer: add this app there (php artisan hop:app-add) and take its secret

# --- 6. Install --------------------------------------------------------------------
hdr "Installing"
if [ "$DRY" = 0 ] && [ ! -d "$DATA" ]; then (umask 077; mkdir -p "$DATA"); fi   # who signed in here is nobody else's business
VERSION="$(git describe --tags --always --dirty 2>/dev/null || echo dev)"
if [ "$RUN" != docker ]; then
  [ "$DRY" = 1 ] || mkdir -p bin
  step "Installing the browser app's packages" npm ci --no-audit --no-fund
  step "Building the browser app" npm run build
  step "Building FileHop $VERSION" env CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o bin/filehop ./cmd/filehop
fi

if [ -f .env ] && [ "$DRY" = 0 ]; then
  if confirm ".env already exists. Keep it?" y; then KEEP_ENV=1; else cp .env ".env.backup-$(date +%Y%m%d%H%M%S)"; KEEP_ENV=0; ok "Old .env saved next to it"; fi
else KEEP_ENV=0; fi
if [ "$KEEP_ENV" = 0 ] && [ "$DRY" = 0 ]; then
  (umask 077; : >.env.new); mv -f .env.new .env
  ok "Wrote .env (private to you; never committed)"
fi
put() { [ "$(get_env .env "$1")" = "$2" ] && grep -q "^$1=" .env || set_env .env "$1" "$2"; }   # a line that is right already stays as it is written
if [ "$DRY" = 0 ]; then   # the answers above, in a new .env and in one that is kept
  if [ "$RUN" = docker ]; then put FILEHOP_ADDR ":8080"; put FILEHOP_DB "/data/$DB_NAME"
  else
    case "$OLD_RUN" in foreground|systemd) ;; *) OLD_BIND=127.0.0.1 ;; esac
    put FILEHOP_ADDR "$OLD_BIND:$PORT"; put FILEHOP_DB "$DATA/$DB_NAME"
  fi
  put FILEHOP_BASE_URL "$URL"
  put FILEHOP_SSO_URL "$HUB_URL"; put FILEHOP_SSO_SECRET "$HUB_SECRET"
  grep -q '^FILEHOP_SSO_CLIENT=.' .env || set_env .env FILEHOP_SSO_CLIENT filehop
  # for update.sh and uninstall.sh; empty for a hub on another computer
  if [ -n "$HUB_DIR" ] || [ -n "$(get_env .env HOP_HUB_DIR)" ]; then put HOP_HUB_DIR "$HUB_DIR"; fi
  chmod 600 .env
  ok "Connected .env to the hub $HUB_URL"
fi


# --- 7. Run scripts ---------------------------------------------------------------------
# A file of an earlier run that is not needed any more, or that would come out different, is kept next to it.
keep_copy() { KEPT="$1.backup-$(date +%Y%m%d%H%M%S)"; mv -f "$1" "$KEPT"; }
write_file() {   # write_file FILE: stdin becomes the file
  cat >"$1.new"; KEPT=''
  if [ -f "$1" ] && ! cmp -s "$1" "$1.new"; then keep_copy "$1"; fi
  mv -f "$1.new" "$1"; ok "Wrote $1${KEPT:+ (the old one is now $KEPT)}"
}
# The compose file stays when it does what was asked, with everything somebody added to it. Only the version changes.
compose_fits() {
  [ -f compose.local.yml ] && grep -qF "\"$DATA:/data" compose.local.yml && grep -q '^ *user:' compose.local.yml \
    && { [ "$PORT" = "$OLD_PORT" ] || [ -z "$OLD_PORT$PORT_SAID" ]; }
}
if [ "$DRY" = 0 ]; then
  if [ "$RUN" != docker ] && [ -f compose.local.yml ]; then keep_copy compose.local.yml; warn "FileHop ran in Docker until now. Stop that container before you start the new one:  docker compose -f $KEPT down"; fi
  if [ "$RUN" != systemd ] && [ -f deploy/generated/filehop.service ]; then keep_copy deploy/generated/filehop.service; warn "FileHop ran as a service until now. If it is switched on, switch it off:  sudo systemctl disable --now filehop"; fi
  if [ "$RUN" = docker ]; then START_WITH='exec docker compose -f compose.local.yml up --build'
  else START_WITH='umask 077   # the database is private to you
set -a; . ./.env; set +a
exec ./bin/filehop'; fi
  cat >start.sh.new <<START
#!/usr/bin/env bash
# Start FileHop. Stop with Ctrl+C.
cd "\$(dirname "\$0")" || exit 1
$START_WITH
START
  chmod +x start.sh.new; mv -f start.sh.new start.sh
  # an install from before the database was private
  for f in "$DATA/$DB_NAME" "$DATA/$DB_NAME-wal" "$DATA/$DB_NAME-shm"; do [ ! -f "$f" ] || chmod go-rwx "$f" 2>/dev/null || true; done
  if [ "$RUN" = docker ] && compose_fits; then
    sed 's#^\( *VERSION: \).*#\1"'"$VERSION"'"#' compose.local.yml >compose.local.yml.new && cat compose.local.yml.new >compose.local.yml; rm -f compose.local.yml.new
    ok "Kept compose.local.yml"
  elif [ "$RUN" = docker ]; then
    # The image runs as a user of its own, who may not write into the data folder made here, and then the server stops
    # at once. So it runs as the owner of the database, or of the folder when there is none yet.
    OWN="$DATA"; [ -f "$DATA/$DB_NAME" ] && OWN="$DATA/$DB_NAME"
    RUN_AS="$(stat -c '%u:%g' "$OWN" 2>/dev/null || stat -f '%u:%g' "$OWN")"
    write_file compose.local.yml <<COMPOSE
# Written by install.sh. Start: docker compose -f compose.local.yml up -d --build
services:
  filehop:
    build:
      context: .
      args:
        VERSION: "$VERSION"
    user: "$RUN_AS"
    restart: unless-stopped
    ports:
      - "127.0.0.1:$PORT:8080"
    env_file: .env
    volumes:
      - "$DATA:/data"
COMPOSE
  fi
  if [ "$RUN" = systemd ]; then
    mkdir -p deploy/generated
    UNIT_DIR="${DIR//%/%%}"   # systemd reads % as the start of a code
    write_file deploy/generated/filehop.service <<UNIT
[Unit]
Description=FileHop
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$UNIT_DIR
EnvironmentFile=$UNIT_DIR/.env
ExecStart="$UNIT_DIR/bin/filehop"
Restart=on-failure
UMask=0077
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
  fi
fi

# --- 8. Self-test: start it, ask it, stop it ---------------------------------------------
if [ "$DRY" = 0 ] && [ "$RUN" != docker ] && have curl; then
  hdr "Self-test"
  TESTDIR="$(mktemp -d)"; TESTPORT="$PORT"; TESTDB="$DATA/$DB_NAME"
  # Something answers on the port already, most likely this FileHop. Its answer would say nothing about the new program,
  # and its database is in use: the new one is tried on another port with an empty database, which goes again.
  if ! port_free "$PORT"; then TESTPORT="$(free_port $((PORT + 1)))"; TESTDB="$TESTDIR/filehop.db"; fi
  ( umask 077; set -a; . ./.env; FILEHOP_ADDR="127.0.0.1:$TESTPORT"; FILEHOP_DB="$TESTDB"; set +a; exec ./bin/filehop ) >"$TESTDIR/log" 2>&1 &
  TESTPID=$!
  UP=0; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if curl -fsS "http://127.0.0.1:$TESTPORT/healthz" >/dev/null 2>&1; then UP=1; break; fi
    kill -0 "$TESTPID" 2>/dev/null || break
    sleep 1
  done
  kill "$TESTPID" 2>/dev/null || true; wait "$TESTPID" 2>/dev/null || true
  if [ "$UP" != 1 ]; then bad "It did not answer. Its log:"; tail -5 "$TESTDIR/log" >&2; rm -rf "$TESTDIR"; exit 1; fi
  if [ "$TESTPORT" = "$PORT" ]; then ok "FileHop started and answered on port $PORT"
  else ok "The new program started and answered (on port $TESTPORT, with an empty database)"; warn "Port $PORT is in use. If that is this FileHop, restart it to run the new program."; fi
  rm -rf "$TESTDIR"
fi

hdr "Done"
if [ "$DRY" = 1 ]; then ok "Dry run finished: nothing was installed"; else ok "FileHop is installed in $DIR"; fi
say ""
case "$RUN" in
  foreground) say "  ${B}Start it:${Z}   cd $(q "$DIR") && ./start.sh" ;;
  systemd)    say "  ${B}Run it as a service:${Z}"; say "    sudo cp $(q "$DIR/deploy/generated/filehop.service") /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable filehop && sudo systemctl restart filehop" ;;
  docker)     say "  ${B}Start it:${Z}   cd $(q "$DIR") && docker compose -f compose.local.yml up -d --build" ;;
  none)       say "  ${B}Start it:${Z}   cd $(q "$DIR") && ./start.sh   ${D}(or run bin/filehop with the variables in .env)${Z}" ;;
esac
say "  ${B}Open it:${Z}    $URL"
hub_closing
say ""
say "  ${B}On the internet:${Z} put nginx or Caddy in front for HTTPS (a ready example is in deploy/), then set the address with https:// in .env."
say "  Update later with ./update.sh · remove with ./uninstall.sh"
say ""
hub_offer_family
if [ "$DRY" = 0 ]; then star_prompt; fi

}
main "$@"; exit $?
