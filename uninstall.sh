#!/usr/bin/env bash
# FileHop: uninstall. Run it in the folder where it is installed. --help lists the options.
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
# HOP family: take this app off the hub it was added to (php artisan hop:app-remove there: the registry row is
# switched off, the hub's .env says disabled, family.list and so start-all.sh drop it). Without the hub on this
# computer, say what to do there.
hop_leave_hub() {
  local hd c php="${PHP_BIN:-php}"
  hd="$(get_env .env HOP_HUB_DIR 2>/dev/null || true)"
  if [ -z "$hd" ]; then
    for c in "$(dirname "$SELF_DIR")/hel-hub" "$(dirname "$SELF_DIR")/hub"; do
      if [ -f "$c/family.list" ] && grep -qE "^$HOP_SLUG [0-9]+ $SELF_DIR\$" "$c/family.list"; then hd="$c"; break; fi
    done
  fi
  if [ -n "$hd" ] && [ -f "$hd/artisan" ]; then
    if [ "$DRY" = 1 ]; then say "   (dry run) cd $(q "$hd") && $php artisan hop:app-remove $HOP_SLUG"
    elif (cd "$hd" && "$php" artisan hop:app-remove "$HOP_SLUG" >/dev/null 2>&1); then ok "Taken off the hub in $hd: its launcher and start-all.sh no longer list $APP"
    else warn "Could not take $APP off the hub in $hd. There, run:  php artisan hop:app-remove $HOP_SLUG"; fi
  elif grep -qE "^$HUB_KEY=.+" .env 2>/dev/null; then
    say "  At the hub ($(get_env .env "$HUB_KEY")), take $APP off the list: Admin → Apps → Turn off, or there:  php artisan hop:app-remove $HOP_SLUG"
  fi
}
main() {
# ---------------------------------------------------------------------------
# Uninstall FileHop (Go). By default only the built program and scripts go.
# Your data goes only if you say so.
# ---------------------------------------------------------------------------
PURGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) YES=1 ;; --dry-run) DRY=1 ;; --purge) PURGE=1 ;;
    -h|--help) say "Usage: ./uninstall.sh [--purge] [--yes] [--dry-run]"; say "  --purge  also delete .env and its copies, the database and its backups (asks you to type the site name)"; exit 0 ;;
    *) bad "Unknown option: $1"; exit 2 ;;
  esac; shift
done
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
cd "$SELF_DIR"
[ -f go.mod ] || die "Run this from the FileHop folder (go.mod not found here)."
hdr "Uninstalling FileHop from $SELF_DIR"
# Where the database is on this computer. In docker the .env has the path inside the container, and the file is in the
# folder that compose.local.yml mounts there.
DBF="$(get_env .env FILEHOP_DB || true)"
if [ -z "$DBF" ]; then if [ -f compose.local.yml ]; then DBF=/data/filehop.db; else DBF=filehop.db; fi; fi   # the server's own defaults
case "$DBF" in /data/*)
  MNT="$(sed -n 's#.*"\(.*\):/data".*#\1#p' compose.local.yml 2>/dev/null | head -1)" || MNT=''
  if [ -n "$MNT" ]; then DBF="$MNT/${DBF#/data/}"; elif [ ! -f "$DBF" ]; then
    if [ -f "$SELF_DIR/data/${DBF#/data/}" ]; then DBF="$SELF_DIR/data/${DBF#/data/}"; else DBF=''; fi
  fi ;;
esac
case "$DBF" in ''|/*) ;; *) DBF="$SELF_DIR/${DBF#./}" ;; esac
if [ -z "$DBF" ]; then DBSAY="the database (in the data folder of the container; nothing here says which one that is)"
elif [ -f "$DBF" ]; then DBSAY="$DBF"; else DBSAY="(no database at $DBF)"; fi
# Everything here goes by its own name: only what the scripts and the program make. A folder goes when it is empty then,
# because it may be one that you keep other things in.
shopt -s nullglob
MADE=(bin/filehop start.sh compose.local.yml compose.local.yml.backup-* deploy/generated/filehop.service deploy/generated/filehop.service.backup-*)
KEPT_DATA=(.env .env.backup-* backups/filehop-*.db backups/filehop-*.db-wal backups/filehop-*.db-shm)
shopt -u nullglob
[ -z "$DBF" ] || KEPT_DATA+=("$DBF" "$DBF-wal" "$DBF-shm")
list_() { local p n=0; for p in "$@"; do if [ -e "$p" ] || [ -L "$p" ]; then say "    $p"; n=1; fi; done; [ "$n" = 1 ] || say "    (nothing)"; }
say "  Will remove (and stop the docker container, if there is one):"; list_ "${MADE[@]}"
if [ "$PURGE" = 1 ]; then say "  ${R}Will also delete your data:${Z}"; else say "  Will keep (run with --purge to remove them too):"; fi
list_ "${KEPT_DATA[@]}"
if [ -z "$DBF" ]; then say "  Will keep:       $DBSAY"; elif [ ! -f "$DBF" ]; then say "    $DBSAY"; fi
proceed "Continue?" || { say "Nothing was changed."; exit 0; }
if [ "$PURGE" = 1 ] && [ "$YES" = 0 ]; then
  NAME='FileHop'
  ask CONFIRM_NAME "Type the site name ($NAME) to confirm deleting your data" ""
  [ "$CONFIRM_NAME" = "$NAME" ] || die "Not confirmed: nothing was changed."
fi
hop_leave_hub
rm_() {
  local p
  for p in "$@"; do
    if [ ! -e "$p" ] && [ ! -L "$p" ]; then continue; fi
    if [ "$DRY" = 1 ]; then say "   (dry run) rm $(q "$p")"; elif rm -f "$p"; then ok "Removed $p"; else warn "Could not remove $p"; fi
  done
}
# rmdir_ FOLDER: only an empty one, and never the root, your home folder or a disk; else say what is still in it
rmdir_() {
  [ -d "$1" ] || return 0
  if [ "$DRY" = 1 ]; then say "   (dry run) rmdir $(q "$1"), if it is empty then"; return 0; fi
  case "$(cd "$1" 2>/dev/null && pwd -P)" in ''|/|"$(cd "${HOME:-/}" 2>/dev/null && pwd -P)"|"$(pwd -P)") return 0 ;; esac
  if rmdir "$1" 2>/dev/null; then ok "Removed $1"; return 0; fi
  say "  $1 stays: there are other files in it, or it is a disk of its own."
  ls -A "$1" 2>/dev/null | sed -n '1,10s/^/    /p; 11s/.*/    .../p'
}
if [ -f compose.local.yml ] && have docker; then
  if [ "$DRY" = 1 ]; then say "   (dry run) docker compose down"; else docker compose -f compose.local.yml down >/dev/null 2>&1 && ok "Stopped the docker container"; fi
fi
if have systemctl && systemctl list-unit-files 2>/dev/null | grep '^filehop.service' >/dev/null; then
  warn "A systemd service named filehop is installed. Remove it yourself:  sudo systemctl disable --now filehop && sudo rm /etc/systemd/system/filehop.service && sudo systemctl daemon-reload"
fi
rm_ "${MADE[@]}"
rmdir_ bin; rmdir_ deploy/generated
if [ "$PURGE" = 1 ]; then
  rm_ "${KEPT_DATA[@]}"
  rmdir_ backups
  [ -z "$DBF" ] || rmdir_ "$(dirname "$DBF")"
fi
hdr "Done"
if [ "$DRY" = 1 ]; then ok "Dry run finished: nothing was removed"; else ok "FileHop was removed from this folder."; fi
if [ "$PURGE" = 1 ]; then say "  The folder itself ($SELF_DIR) is still here: delete it yourself when you are sure:  rm -rf $(q "$SELF_DIR")"
else say "  The folder itself ($SELF_DIR) is still here, with what was kept."; fi

}
main "$@"; exit $?
