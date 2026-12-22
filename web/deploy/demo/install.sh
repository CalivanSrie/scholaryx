#!/usr/bin/env bash
set -euo pipefail
umask 022

SRV=${SCX_SRV:-/srv/scholaryx}
ETC=${SCX_ETC:-/etc/scholaryx}
UNIT_DIR=${SCX_UNIT_DIR:-/etc/systemd/system}
SVC_USER=${SCX_USER:-scholaryx}
SERVICE=${SCX_SERVICE:-scholaryx}
NEW_PORT=${SCX_PORT:-}
KEEP=${SCX_KEEP:-3}
WAIT=${SCX_HEALTH_SECONDS:-300}
HERE=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RELEASES="$SRV/releases"
CURRENT="$SRV/current"
DATA="$SRV/data"
ENV_FILE="$ETC/secrets.env"
LOCK="$SRV/.install.lock"
UNIT_FILE="$UNIT_DIR/$SERVICE.service"
HAVE_LOCK=0
UNIT_TMP=''
UNIT_OLD=''

say() { printf '[install] %s\n' "$*"; }
die() { printf '[install] ERROR: %s\n' "$*" 1>&2; exit 1; }

release_ok() {
  local name=$1
  [[ $name =~ ^[0-9a-f]{40}$ ]]
}

number_ok() {
  [[ $1 =~ ^[1-9][0-9]{0,8}$ ]]
}

port_ok() {
  number_ok "$1" && (( $1 >= 1024 && $1 <= 65535 ))
}

path_ok() {
  local p=$1
  [[ $p =~ ^/[A-Za-z0-9._/-]+$ ]] || return 1
  [[ $p != */ && $p != *//* && $p != *..* && "$p/" != */./* ]]
}

system_dir() {
  case $1 in
    /bin|/boot|/dev|/etc|/home|/lib|/lib32|/lib64|/libx32|/media|/mnt|/opt|/proc|/root|/run|/sbin|/snap|/srv|/sys|/tmp|/usr|/var) return 0 ;;
    /bin/*|/boot/*|/dev/*|/lib/*|/lib32/*|/lib64/*|/libx32/*|/proc/*|/run/*|/sbin/*|/sys/*|/usr/*) return 0 ;;
    /etc/systemd|/etc/systemd/*|/var/lib|/var/log|/var/tmp|/var/run|/var/cache|/var/spool) return 0 ;;
  esac
  return 1
}

no_link() {
  [[ ! -L $1 ]] || die "$1 is a symbolic link: give the real folder or file, or remove the link"
}

root_owned() {
  local owner='' mode=''
  read -r owner mode < <(stat -c '%u %a' -- "$1") || return 1
  [[ $owner == 0 && $mode =~ ^[0-7]+$ ]] && (( (8#$mode & 8#022) == 0 ))
}

user_uid_ok() {
  local uid
  uid=$(id -u -- "$SVC_USER" 2>/dev/null) || return 0
  [[ $uid =~ ^[0-9]+$ ]] && (( 10#$uid != 0 ))
}

unlock() {
  if [[ $HAVE_LOCK == 1 ]]; then
    rmdir -- "$LOCK" 2>/dev/null || true
  fi
}

cleanup() {
  if [[ -n $UNIT_TMP ]]; then
    rm -f -- "${UNIT_TMP:?}"
  fi
  if [[ -n $UNIT_OLD ]]; then
    rm -f -- "${UNIT_OLD:?}"
  fi
  unlock
}

quote_open() {
  local v=$1 i c state=pre
  for (( i = 0; i < ${#v}; i++ )); do
    c=${v:i:1}
    if [[ $state == sq ]]; then
      if [[ $c == "'" ]]; then state=pre; fi
    elif [[ $state == dq ]]; then
      if [[ $c == '\' ]]; then
        i=$((i + 1))
      elif [[ $c == '"' ]]; then
        state=pre
      fi
    elif [[ $c == '\' ]]; then
      i=$((i + 1))
      state=val
    elif [[ $state == pre && $c == "'" ]]; then
      state=sq
    elif [[ $state == pre && $c == '"' ]]; then
      state=dq
    elif [[ $c != [[:space:]] ]]; then
      state=val
    fi
  done
  [[ $state == sq || $state == dq ]]
}

env_value() {
  local key=$1 file=${2:-$ENV_FILE} line name value result='' found=0 q
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    line=${line#"${line%%[![:space:]]*}"}
    [[ $line != *\\ ]] || die "$file: a line ends with a backslash; write every setting on one line"
    [[ -n $line && $line != \#* && $line != \;* && $line == *=* ]] || continue
    name=${line%%=*}
    name=${name%"${name##*[![:space:]]}"}
    value=${line#*=}
    ! quote_open "$value" || die "$file: the quote in the value of $name is not closed on its line"
    [[ $name == "$key" ]] || continue
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
    if (( ${#value} >= 2 )); then
      q=${value:0:1}
      if [[ ( $q == '"' || $q == "'" ) && ${value: -1} == "$q" ]]; then
        value=${value:1:${#value}-2}
      fi
    fi
    if (( found )) && [[ $value != "$result" ]]; then
      die "$file sets $key more than once with different values"
    fi
    result=$value
    found=1
  done < "$file"
  printf '%s' "$result"
}

current_release() {
  local target name
  target=$(readlink -- "$CURRENT")
  target=${target%/}
  name=${target##*/}
  if release_ok "$name" && [[ $target == "releases/$name" || $target == "$RELEASES/$name" ]]; then
    printf '%s' "$name"
  else
    die "$CURRENT points at $target, not at a release of $RELEASES; move it away first"
  fi
}

point_current_at() {
  local name=$1
  release_ok "$name" || die "not a release name: $name"
  [[ -d "$RELEASES/$name/web" ]] || die "release $name is missing"
  ln -sfn -- "releases/$name" "$SRV/current.new"
  mv -Tf -- "$SRV/current.new" "$CURRENT"
}

healthy() {
  local url_host=$HOST end
  [[ $url_host == *:* ]] && url_host="[$url_host]"
  end=$((SECONDS + WAIT))
  while (( SECONDS < end )); do
    if curl -fsS --noproxy '*' -o /dev/null --max-time 5 "http://$url_host:$PORT/api/health/live" 2>/dev/null; then
      return 0
    fi
    sleep 2
  done
  return 1
}

restart_service() {
  systemctl reset-failed -- "$SERVICE" 2>/dev/null || true
  systemctl restart -- "$SERVICE" || say "systemctl restart $SERVICE reported a failure"
}

restore_unit() {
  [[ -n $UNIT_OLD ]] || return 1
  chmod 0644 -- "$UNIT_OLD"
  mv -Tf -- "$UNIT_OLD" "$UNIT_FILE"
  UNIT_OLD=''
  systemctl daemon-reload || say "systemctl daemon-reload reported a failure"
  say "$SERVICE.service put back as it was before this install"
}

prune() {
  local keep_now=$1 keep_prev=$2 count=0 name
  while IFS= read -r name; do
    [[ -n $name ]] || continue
    release_ok "$name" || continue
    count=$((count + 1))
    if [[ $name == "$keep_now" || $name == "$keep_prev" ]]; then
      continue
    fi
    if (( count > KEEP )); then
      say "removing old release $name"
      rm -rf -- "${RELEASES:?}/${name:?}"
    fi
  done < <(cd -- "$RELEASES" && ls -1t)
  for name in "$RELEASES"/.tmp-*; do
    [[ -e $name ]] || continue
    rm -rf -- "${name:?}"
  done
}

swap_prefix() {
  local value=$1 from=$2 to=$3
  if [[ $value == "$from" || $value == "$from"/* ]]; then
    printf '%s' "$to${value#"$from"}"
  else
    printf '%s' "$value"
  fi
}

render_unit() {
  local line key value out=''
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    if [[ $line == *=* ]]; then
      key=${line%%=*}
      value=${line#*=}
      case $key in
        User|Group) line="$key=$SVC_USER" ;;
        WorkingDirectory|ReadWritePaths) line="$key=$(swap_prefix "$value" /srv/scholaryx "$SRV")" ;;
        EnvironmentFile) line="$key=$(swap_prefix "$value" /etc/scholaryx "$ETC")" ;;
      esac
    fi
    out+="$line"$'\n'
  done < "$HERE/scholaryx.service"
  printf '%s' "$out"
}

render_env() {
  local line key value out=''
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    if [[ $line == *=* ]]; then
      key=${line%%=*}
      value=${line#*=}
      if [[ $key == PORT && -n $NEW_PORT ]]; then
        value=$NEW_PORT
      else
        value=$(swap_prefix "$value" /srv/scholaryx "$SRV")
      fi
      line="$key=$value"
    fi
    out+="$line"$'\n'
  done < "$HERE/secrets.env.example"
  printf '%s' "$out"
}

path_ok "$SRV" || die "SCX_SRV must be an absolute folder of letters, digits, . _ - / with no . or .. part and no //"
path_ok "$ETC" || die "SCX_ETC must be an absolute folder of letters, digits, . _ - / with no . or .. part and no //"
path_ok "$UNIT_DIR" || die "SCX_UNIT_DIR must be an absolute folder of letters, digits, . _ - / with no . or .. part and no //"
if system_dir "$SRV"; then die "SCX_SRV must be a folder of its own, not $SRV"; fi
if system_dir "$ETC"; then die "SCX_ETC must be a folder of its own, not $ETC"; fi
[[ $SVC_USER =~ ^[a-z_][a-z0-9_-]{0,31}$ && $SVC_USER != root ]] || die "SCX_USER must be a system user name other than root (a-z, 0-9, _ -)"
user_uid_ok || die "SCX_USER $SVC_USER has uid 0; give a user of its own"
[[ $SERVICE =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "SCX_SERVICE must be a unit name that starts with a letter or digit, then letters, digits, . _ -"
number_ok "$KEEP" && (( KEEP >= 2 )) || die "SCX_KEEP must be a number of at least 2, without a leading 0"
number_ok "$WAIT" || die "SCX_HEALTH_SECONDS must be a number of at least 1, without a leading 0"
if [[ -z $NEW_PORT && -f $ETC/site.conf ]]; then
  no_link "$ETC"
  no_link "$ETC/site.conf"
  NEW_PORT=$(env_value PORT "$ETC/site.conf")
fi
if [[ -n $NEW_PORT ]]; then
  port_ok "$NEW_PORT" || die "SCX_PORT must be a number from 1024 to 65535, without a leading 0"
fi

if [[ ${1:-} == --print-config ]]; then
  (( $# == 1 )) || die "unknown option $2 (use no options, or --print-config alone)"
  printf '== %s.service\n' "$SERVICE"
  render_unit
  printf '== %s\n' "$ENV_FILE"
  render_env
  exit 0
fi
(( $# == 0 )) || die "unknown option $1 (use no options, or --print-config)"

IS_ROOT=0
if [[ $(id -u) == 0 ]]; then
  IS_ROOT=1
fi
if [[ $IS_ROOT != 1 && ${SCX_ALLOW_NON_ROOT:-} != 1 ]]; then
  die "run as root (sudo bash install.sh)"
fi
for cmd in tar sha256sum curl node npm systemctl useradd chown install ln mv readlink mktemp cmp stat id; do
  command -v "$cmd" >/dev/null 2>&1 || die "$cmd is not installed"
done

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[[ $NODE_MAJOR =~ ^[0-9]+$ ]] && (( NODE_MAJOR >= 24 )) || die "Node 24 or newer is needed (found $(node -v))"

cd -- "$HERE"
for f in COMMIT SHA256SUMS install.sh scholaryx.service secrets.env.example; do
  [[ -f $f ]] || die "$f is missing next to install.sh"
done
COMMIT=$(tr -d '\r\n' < COMMIT)
release_ok "$COMMIT" || die "COMMIT does not hold a full commit id"
TARBALL="scholaryx-$COMMIT.tar.gz"
[[ -f $TARBALL ]] || die "$TARBALL is missing"
for f in "$TARBALL" COMMIT install.sh scholaryx.service secrets.env.example; do
  grep -Eq "^[0-9a-f]{64}  $f\$" SHA256SUMS || die "SHA256SUMS does not list $f"
done
sha256sum --quiet --strict -c SHA256SUMS || die "a file of the bundle does not match SHA256SUMS"
say "bundle checked: commit $COMMIT"

no_link "$SRV"
no_link "$ETC"
[[ -d $SRV ]] || install -d -m 0755 -- "$SRV"
[[ -d $ETC ]] || install -d -m 0755 -- "$ETC"
if [[ $IS_ROOT == 1 ]]; then
  root_owned "$SRV" || die "$SRV must belong to root and must not be writable by its group or by others"
  root_owned "$ETC" || die "$ETC must belong to root and must not be writable by its group or by others"
fi
no_link "$RELEASES"
[[ -d $RELEASES ]] || install -d -m 0755 -- "$RELEASES"
if mkdir -- "$LOCK" 2>/dev/null; then
  HAVE_LOCK=1
  trap cleanup EXIT
else
  die "another install is running ($LOCK); remove that folder if it was left by a stopped install"
fi
PREVIOUS=''
if [[ -L $CURRENT ]]; then
  PREVIOUS=$(current_release)
elif [[ -e $CURRENT ]]; then
  die "$CURRENT is not a link; move it away first"
fi

if id -u -- "$SVC_USER" >/dev/null 2>&1; then
  say "user $SVC_USER exists"
else
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$SVC_USER"
  say "user $SVC_USER made"
fi
SVC_UID=$(id -u -- "$SVC_USER") || die "user $SVC_USER cannot be found"
[[ $SVC_UID =~ ^[0-9]+$ ]] && (( 10#$SVC_UID != 0 )) || die "user $SVC_USER has uid 0; give a user of its own"

no_link "$DATA"
[[ -e $DATA ]] || mkdir -- "$DATA"
[[ -d $DATA && ! -L $DATA ]] || die "$DATA is not a folder"
chmod 0700 -- "$DATA"
chown -h -- "$SVC_USER:$SVC_USER" "$DATA"

no_link "$ENV_FILE"
if [[ -e $ENV_FILE ]]; then
  say "$ENV_FILE kept as it is"
else
  (
    umask 077
    tmp=$(mktemp -- "$ETC/.secrets.env.XXXXXX")
    trap 'rm -f -- "${tmp:?}"' EXIT
    render_env > "$tmp"
    chmod 0600 -- "$tmp"
    mv -Tf -- "$tmp" "$ENV_FILE"
  )
  say "$ENV_FILE made from secrets.env.example"
fi
MODE_LOCK=$(env_value SCX_SITE_MODE_LOCK)
HOST=$(env_value HOST)
PORT=$(env_value PORT)
[[ $MODE_LOCK == demo ]] || die "$ENV_FILE must hold SCX_SITE_MODE_LOCK=demo"
[[ $HOST == 127.0.0.1 || $HOST == ::1 ]] || die "$ENV_FILE must hold HOST=127.0.0.1 (or ::1): the site is reached through the tunnel only"
port_ok "$PORT" || die "$ENV_FILE must hold PORT=<1024-65535>"

REL="$RELEASES/$COMMIT"
if [[ -f $REL/.scx-installed && -d $REL/web/node_modules ]] && cmp -s -- "$REL/.scx-installed" COMMIT; then
  say "release $COMMIT is already unpacked"
else
  TMP="$RELEASES/.tmp-$COMMIT"
  rm -rf -- "${TMP:?}"
  install -d -m 0755 -- "$TMP"
  tar -xzf "$TARBALL" -C "$TMP" --no-same-owner
  [[ -f $TMP/web/server/index.js && -f $TMP/web/package-lock.json ]] || die "the archive does not hold web/"
  (cd -- "$TMP/web" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
  install -m 0644 -- COMMIT "$TMP/.scx-installed"
  if [[ -e $REL ]]; then
    [[ $COMMIT != "$PREVIOUS" ]] || die "release $COMMIT is in use but incomplete; install another bundle first"
    rm -rf -- "${REL:?}"
  fi
  mv -T -- "$TMP" "$REL"
  say "release $COMMIT unpacked"
fi
touch -- "$REL"

[[ -d $UNIT_DIR ]] || install -d -m 0755 -- "$UNIT_DIR"
UNIT_TMP=$(mktemp -- "$UNIT_DIR/.$SERVICE.unit-new.XXXXXX")
render_unit > "$UNIT_TMP"
chmod 0644 -- "$UNIT_TMP"
if [[ -f $UNIT_FILE ]] && cmp -s -- "$UNIT_TMP" "$UNIT_FILE"; then
  rm -f -- "${UNIT_TMP:?}"
  UNIT_TMP=''
  say "$SERVICE.service unchanged"
else
  if [[ -f $UNIT_FILE ]]; then
    UNIT_OLD=$(mktemp -- "$UNIT_DIR/.$SERVICE.unit-old.XXXXXX")
    cp -- "$UNIT_FILE" "$UNIT_OLD"
  fi
  mv -Tf -- "$UNIT_TMP" "$UNIT_FILE"
  UNIT_TMP=''
  say "$SERVICE.service installed"
fi
if ! systemctl daemon-reload || ! systemctl enable --quiet -- "$SERVICE"; then
  restore_unit || true
  die "systemd did not take $SERVICE.service"
fi

point_current_at "$COMMIT"
say "current -> releases/$COMMIT (before: ${PREVIOUS:-none})"
restart_service
if healthy; then
  say "the site answers on $HOST:$PORT"
  prune "$COMMIT" "$PREVIOUS"
  say "done: $COMMIT"
  exit 0
fi

say "the site did not answer on $HOST:$PORT within $WAIT seconds"
WENT_BACK=0
if restore_unit; then
  WENT_BACK=1
fi
if [[ -z $PREVIOUS ]]; then
  systemctl disable --now --quiet -- "$SERVICE" || say "systemctl disable $SERVICE reported a failure"
  rm -f -- "${CURRENT:?}"
  say "nothing ran before this first install, so $SERVICE is stopped: see journalctl -u $SERVICE, then run install.sh again"
  exit 1
fi
if [[ $PREVIOUS != "$COMMIT" && -d $RELEASES/$PREVIOUS/web ]]; then
  say "going back to release $PREVIOUS"
  point_current_at "$PREVIOUS"
  WENT_BACK=1
fi
if [[ $WENT_BACK == 1 ]]; then
  restart_service
  if healthy; then
    say "the site answers again with what ran before; release $COMMIT stays unpacked but unused"
  else
    say "what ran before does not answer either: see journalctl -u $SERVICE"
  fi
else
  say "no earlier release or service file to go back to: see journalctl -u $SERVICE"
fi
exit 1
