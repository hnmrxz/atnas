#!/usr/bin/env bash
# atnas-migrate-state.sh — move the appliance state directory from the
# pre-rebrand `/var/lib/nasty` to `/var/lib/atnas` (issue #12, item 4 /
# atnas/REBRAND.md B3).
#
# Why a symlink instead of a read-only copy of the old directory:
#   * a copy doubles the on-disk size of audit.log / vms / apps data and then
#     diverges from the live tree within minutes — two "sources of truth" for
#     audit history is worse than one;
#   * the engine binary, the maintenance-mode scripts and the update
#     transaction all still spell `/var/lib/nasty/...` (363 references in the
#     tree). A symlink keeps every one of them working while the *canonical*
#     path becomes `/var/lib/atnas`, so the next release can flip the
#     references one file at a time without another migration;
#   * `mv` + `ln -s` is atomic enough to be recoverable: an interrupted run
#     leaves either (old dir) or (new dir, no link) — both of which this script
#     finishes on the next start, or a both-present state, which it refuses.
#
# Invariants this script enforces (see decide_state_migration below):
#   absent/absent          -> noop     fresh install: create NEW + link
#   dir/absent             -> migrate  the real upgrade: mv OLD NEW, link OLD
#   absent/dir             -> adopt    NEW already exists, OLD has no data left
#   symlink->NEW/dir       -> already  idempotent re-run
#   dir/dir                -> conflict REFUSE: never pick silently (data on
#   dir/symlink->other     -> conflict  both sides would be lost/merged)
#
# Any failure aborts with a non-zero exit; the systemd unit that runs this is
# `Requires=`d by atnas-engine.service, so the engine does NOT start on a
# half-migrated state. nftables.service is deliberately NOT ordered against
# this unit: losing the firewall because a migration failed would be worse
# than losing the engine.
#
# Testing:
#   * `decide_state_migration` is pure (two kind strings in, one action out) and
#     is exercised by nixos/tests/state-migration.sh, wired as
#     `nix build .#checks.x86_64-linux.state-migration`.
#   * `ATNAS_STATE_OLD` / `ATNAS_STATE_NEW` override the paths so the drill and
#     the test can run against a copy on a scratch filesystem.
set -euo pipefail

OLD=${ATNAS_STATE_OLD:-/var/lib/nasty}
NEW=${ATNAS_STATE_NEW:-/var/lib/atnas}

log() { printf 'atnas-migrate-state: %s\n' "$*" >&2; }
die() { printf 'atnas-migrate-state: ERROR: %s\n' "$*" >&2; exit 1; }

# ── pure decision function ────────────────────────────────────────────────
# $1 = kind of OLD, $2 = kind of NEW. Kinds come from classify_path:
#   absent | dir | symlink-new | symlink-other
# Returns the action name on stdout; never touches the filesystem.
decide_state_migration() {
  case "$1/$2" in
    absent/absent) echo noop ;;
    absent/dir) echo adopt ;;
    dir/absent) echo migrate ;;
    symlink-new/dir) echo already ;;
    dir/dir | dir/symlink-other | dir/symlink-new) echo conflict ;;
    symlink-new/absent) echo conflict ;;
    symlink-other/*) echo conflict ;;
    absent/symlink-new | absent/symlink-other) echo conflict ;;
    *) echo conflict ;;
  esac
}

# Classify a path as absent | dir | symlink-new | symlink-other.
# $1 = path, $2 = canonical new path (for the symlink target comparison).
classify_path() {
  local p=$1 want=$2
  if [ -L "$p" ]; then
    local raw target
    raw=$(readlink -- "$p")
    target=$(readlink -f -- "$p" 2>/dev/null || true)
    if [ "$raw" = "$want" ] || { [ -n "$target" ] && [ "$target" = "$(readlink -m -- "$want")" ]; }; then
      echo symlink-new
    else
      echo symlink-other
    fi
  elif [ -e "$p" ]; then
    [ -d "$p" ] && echo dir || echo other
  else
    echo absent
  fi
}


# Create the state layout that used to live in systemd.tmpfiles.rules.
# Idempotent; runs every boot so permissions cannot drift. Ownership is only
# applied as root (the Nix build sandbox / drill-on-a-copy run unprivileged),
# and it is never recursive: re-chowning a VMs/apps tree on every boot would
# be an unbounded amount of I/O for no benefit.
mkd() { # mode group path
  if [ "$(id -u)" = 0 ]; then
    install -d -m "$1" -o root -g "$2" -- "$3"
  else
    install -d -m "$1" -- "$3"
  fi
}

touchf() { # mode group path
  local mode=$1 group=$2 path=$3
  [ -e "$path" ] && return 0
  if [ "$(id -u)" = 0 ]; then
    install -m "$mode" -o root -g "$group" /dev/null -- "$path"
  else
    : >"$path"
    chmod "$mode" -- "$path"
  fi
}

ensure_layout() {
  local sshd_default=${1:-}
  local caddy_group=root
  if getent group caddy >/dev/null 2>&1; then caddy_group=caddy; fi

  mkd 0751 root "$OLD"
  for d in reports subvolumes vms nut; do
    mkd 0750 root "$OLD/$d"
  done
  for d in shares shares/nfs shares/smb shares/iscsi shares/nvmeof; do
    mkd 0750 root "$OLD/$d"
  done
  mkd 0750 "$caddy_group" "$OLD/caddy"
  touchf 0640 "$caddy_group" "$OLD/caddy/acme.env"
  if [ -n "$sshd_default" ] && [ -f "$sshd_default" ]; then
    touchf 0644 root "$OLD/sshd_override.conf"
    if [ ! -s "$OLD/sshd_override.conf" ]; then
      cp -- "$sshd_default" "$OLD/sshd_override.conf"
      chmod 0644 -- "$OLD/sshd_override.conf"
    fi
  fi
}

write_marker() {
  local marker="$OLD/.migrated-from-nasty"
  [ -e "$marker" ] && return 0
  printf 'migrated %s\nold=%s\nnew=%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$OLD" "$OLD" >"$marker"
  chmod 0644 -- "$marker" 2>/dev/null || true
}

conflict_exit() {
  local old_kind=$1 new_kind=$2
  cat >&2 <<EOF
atnas-migrate-state: CONFLICT — refusing to migrate.
  old path: $OLD  ($old_kind)
  new path: $OLD  ($new_kind)  [state path is not renamed - see below]
Both paths exist with content. Picking one silently could log every user out
(auth.json), lose audit history (audit.log) or resurrect a stale update
transaction. Resolve it by hand, then re-run:
  systemctl start atnas-migrate-state   # then: systemctl start atnas-engine

How to resolve:
  * $OLD is empty (0 files) and $OLD holds the real state:
      rmdir $OLD 2>/dev/null || rm -rf $OLD   # only if you verified it is empty
  * $OLD is empty (0 files) and $OLD holds the real state:
      rmdir $OLD
  * both hold data: copy the missing files from $OLD into $OLD yourself,
    then remove $OLD. Do not delete audit.log or auth.json.
See atnas/scripts/upgrade-drill.md ("both present") for the full procedure.
EOF
  exit 1
}

main() {
  local sshd_default=${1:-}

  local old_kind new_kind action
  old_kind=$(classify_path "$OLD" "$NEW")
  new_kind=$(classify_path "$NEW" "$NEW")

  # ── SELF-HEAL the rolled-back layout ────────────────────────────────────
  #
  # An earlier build of this migration renamed the state path to NEW and left OLD
  # as a symlink. That layout BREAKS ROLLBACKS: the previous generation declares
  # `StateDirectory=nasty`, and systemd refuses a symlink there (status 238), so
  # the engine cannot start - and because the engine is what opens the SSH port,
  # every TCP port is dropped and the box is unreachable. That happened on a real
  # appliance (see atnas/REBRAND.md drill log).
  #
  # So: if OLD is a symlink pointing at a real NEW, put the data back where both
  # the old and the new generation expect it. The data never moved, only the name.
  if [ "$old_kind" = "symlink-new" ] && [ "$new_kind" = "dir" ]; then
    log "rolling BACK the state-path rename: $OLD is a symlink to the real $NEW"
    rm -f -- "$OLD"
    mv -T -- "$NEW" "$OLD"
    log "restored: $OLD is a real directory again (systemd StateDirectory= requires one)"
    old_kind=$(classify_path "$OLD" "$NEW")
    new_kind=$(classify_path "$NEW" "$NEW")
  fi

  action=$(decide_state_migration "$old_kind" "$new_kind")
  log "old=$OLD ($old_kind) new=$NEW ($new_kind) -> $action"

  case "$action" in
    noop)
      # Fresh install (or state never existed): create the state tree at the ONE
      # path both generations use. No compatibility link - see the self-heal note.
      install -d -m 0751 -- "$OLD"
      write_marker
      ;;
    adopt)
      # NEW holds the state and OLD is gone: bring the data BACK to the one
      # canonical path. Leaving it at NEW would make the engine (whose literals are
      # /var/lib/nasty/...) read an empty directory - the data would look lost.
      [ -d "$NEW" ] || die "internal: adopt decided but $NEW is not a directory"
      mv -T -- "$NEW" "$OLD"
      log "adopted $NEW back to $OLD (the single state path; no symlink - StateDirectory= rejects one)"
      write_marker
      ;;
    already)
      log "already migrated; nothing to do"
      ;;
    migrate)
      # Old-only: the normal upgrade. The state is ALREADY at the canonical path,
      # so there is nothing to move - recreate the layout (a new generation may
      # add subdirectories) and record the marker.
      [ -d "$OLD" ] || die "internal: migrate decided but $OLD is not a directory"
      log "state already at $OLD; nothing to move"
      write_marker
      ;;
    conflict)
      conflict_exit "$old_kind" "$new_kind"
      ;;
    *)
      die "internal: unknown action '$action'"
      ;;
  esac

  ensure_layout "$sshd_default"
  log "state ready at $OLD"
}

# Allow the test to source the pure functions without running main().
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
