#!/usr/bin/env bash
# atnas-migrate-state.sh — rename the appliance state directory from the
# pre-rebrand /var/lib/nasty to /var/lib/atnas.
#
# Runs as `atnas-migrate-state.service` on every boot, ordered before every
# unit that owns state (`Before=` + `Requires=` from atnas-engine etc.), and is
# the ONLY component that touches either path.
#
# ── DECISION RECORD: why the rename is opt-in (a one-way door) ────────────
#
# The requirement was: rename the state path AND leave the old path usable for
# a rollback to a pre-rebrand generation. Every mechanism that keeps both paths
# usable is worse than the problem it solves:
#
#   * symlink at the OLD path -> the new generation's state: the pre-rebrand
#     units declare `StateDirectory=nasty`, and systemd REFUSES a symlink there
#     with 238/STATE_DIRECTORY. The old engine then does not start, and since
#     the engine is what opens the SSH port, every TCP port is dropped while
#     ping still answers. That is incident 1 (atnas/HISTORY.md §8) — this
#     script must never create that layout, and it actively heals it.
#   * bind mount of the old path onto the new one: the mount can only be
#     declared by the NEW generation, so it is gone after a rollback (the old
#     generation has no mount unit); and while it IS present, the pre-rebrand
#     copy of this script classifies the old path as a real directory and
#     refuses to start the engine (`dir/dir` conflict). Dead on both sides.
#   * a copy instead of a move: two live state trees (audit.log, auth.json,
#     apps/, vms/) that diverge within minutes. Two sources of truth for auth
#     and audit history is the worst option of all.
#
# So the honest answer is: there is no safe way to keep the old path usable
# while the data has moved. The rename is therefore OPT-IN
# (`services.atnas.stateMigration.acceptStateRename`, or
# `ATNAS_STATE_ACCEPT_RENAME=1` / `--accept-rename` for a drill) and this
# script REFUSES to move anything without it, leaving the old path exactly as
# it found it.
#
# What refuses costs: the unit fails, and it is `Requires=`d by the engine, so
# the candidate generation does not start its engine. The engine-driven update
# transaction health-checks the new generation and rolls the box back to the
# pre-rename one (state intact). An unattended fleet therefore never lands on a
# half-renamed box; the operator approves the rename for the release whose
# engine actually reads /var/lib/atnas.
#
# Rollback, once approved:
#   * pre-rebrand generations that carry this unit (all of them since #12)
#     adopt the data back themselves at boot: their copy of this script sees
#     `OLD absent / NEW dir` and does `mv NEW OLD` before their engine starts.
#   * generations older than the unit are the residue of the one-way door:
#     `atnas-migrate-state --revert` moves the data back atomically (the same
#     same-filesystem rename, in the other direction).
#
# Invariants (see decide_state_migration below; exercised by
# nixos/tests/state-migration.sh, wired as `nix build .#checks.<system>.state-migration`):
#
#   old/NEW kind            action
#   absent/absent           fresh            create the layout at NEW
#   absent/dir              already          nothing to do (idempotent)
#   symlink->NEW/dir        heal-old-link    drop the 238-trap, data already at NEW
#   dir/absent              migrate (accept) | refuse (no accept)
#   dir/dir, NEW empty      adopt-empty      remove the empty skeleton, then migrate
#   dir/dir, NEW has data   conflict         refuse; never merge, never pick
#   dir/symlink->OLD        heal-new-link    NEW must be a real directory (238)
#   anything else           conflict
#
# Invariants the move itself keeps:
#   * atomic: same-filesystem `mv` (rename(2)), never copy+delete. A different
#     filesystem is refused, not emulated.
#   * durable: the parent directory is synced before the engine starts.
#   * idempotent: a second run is a no-op; a half-finished earlier attempt (an
#     empty NEW skeleton) is healed.
#   * never destructive: a conflict deletes and copies nothing.
#
# Testing:
#   * `decide_state_migration` is pure (kinds + flags in, one action out).
#   * `ATNAS_STATE_OLD` / `ATNAS_STATE_NEW` override the paths so the drill and
#     the test run against a copy on a scratch filesystem.
set -euo pipefail

OLD=${ATNAS_STATE_OLD:-/var/lib/nasty}
NEW=${ATNAS_STATE_NEW:-/var/lib/atnas}
ACCEPT=${ATNAS_STATE_ACCEPT_RENAME:-0}
# Pre-rebrand sibling state directories that live next to the state path and
# belong to the same rename: the maintenance Caddy state directory and the
# recovery staging workspace. Both are regenerable, so moving them is
# best-effort and never fatal.
SIBLINGS=(maintenance-caddy recovery)

MODE=migrate

log() { printf 'atnas-migrate-state: %s\n' "$*" >&2; }
warn() { printf 'atnas-migrate-state: WARNING: %s\n' "$*" >&2; }
die() { printf 'atnas-migrate-state: ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
Usage: atnas-migrate-state [--accept-rename] [--revert] [--status] [SSHD_DEFAULT]

  --accept-rename   approve the one-way rename (also ATNAS_STATE_ACCEPT_RENAME=1)
  --revert          move the state back to the pre-rebrand path (rollback helper)
  --status          print what would happen; change nothing
  SSHD_DEFAULT      optional seed file for sshd_override.conf (set by the unit)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --accept-rename) ACCEPT=1 ;;
    --revert) MODE=revert ;;
    --status) MODE=status ;;
    -h|--help) usage; exit 0 ;;
    --) shift; break ;;
    -*) usage; die "unknown option: $1" ;;
    *) break ;;
  esac
  shift
done
SSHD_DEFAULT=${1:-}

# ── pure decision function ────────────────────────────────────────────────
# $1 = kind of OLD (classify_path result against NEW)
# $2 = kind of NEW (classify_path result against OLD)
# $3 = "yes" when NEW exists as a directory holding at least one non-directory
#      entry (a file or a symlink), "no" when it is empty or absent
# $4 = "1" when the operator approved the rename
# Prints exactly one action name; never touches the filesystem.
decide_state_migration() {
  local old_kind=$1 new_kind=$2 new_has_files=$3 accept=$4
  case "$old_kind/$new_kind" in
    absent/absent) echo fresh ;;
    absent/dir) echo already ;;
    # The earlier build of this migration left OLD as a symlink. The data is
    # already at NEW; the link is the 238-trap for the pre-rebrand engine.
    symlink-target/dir) echo heal-old-link ;;
    dir/absent)
      if [ "$accept" = 1 ]; then echo migrate; else echo refuse; fi
      ;;
    dir/dir)
      if [ "$new_has_files" = yes ]; then
        echo conflict
      elif [ "$accept" = 1 ]; then
        echo adopt-empty
      else
        echo refuse
      fi
      ;;
    # NEW must be a real directory: systemd refuses StateDirectory= on a
    # symlink (238). If it points at OLD the data is safe there.
    dir/symlink-target) echo heal-new-link ;;
    absent/symlink-target) echo conflict ;;
    absent/symlink-other) echo conflict ;;
    dir/symlink-other) echo conflict ;;
    symlink-target/absent) echo conflict ;;
    symlink-other/*) echo conflict ;;
    *) echo conflict ;;
  esac
}

# Classify a path: absent | dir | symlink-target | symlink-other | other.
# A symlink whose target resolves to $2 is `symlink-target`; anything else
# (including a symlink we cannot resolve) is `symlink-other`.
classify_path() {
  local p=$1 want=$2
  if [ -L "$p" ]; then
    local raw target want_abs
    raw=$(readlink -- "$p")
    target=$(readlink -f -- "$p" 2>/dev/null || true)
    want_abs=$(readlink -m -- "$want")
    if [ "$raw" = "$want" ] || { [ -n "$target" ] && [ "$target" = "$want_abs" ]; }; then
      echo symlink-target
    else
      echo symlink-other
    fi
  elif [ -e "$p" ]; then
    if [ -d "$p" ]; then echo dir; else echo other; fi
  else
    echo absent
  fi
}

# Same filesystem? The state move must be a rename(2), which is only atomic
# within one filesystem. Changing 0 <=> non-zero means "different device".
same_filesystem() {
  local a=$1 b=$2
  [ "$(stat -c %d -- "$a")" = "$(stat -c %d -- "$b")" ]
}

# Does this directory hold anything that is not a directory? Prints yes/no.
# Symlinks and regular files both count as state (update result roots, appdata,
# audit.log, ...). Missing paths are "no".
tree_has_files() {
  local dir=$1
  [ -d "$dir" ] || { echo no; return 0; }
  if [ -n "$(find "$dir" -mindepth 1 ! -type d -print -quit 2>/dev/null)" ]; then
    echo yes
  else
    echo no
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

  mkd 0751 root "$NEW"
  for d in reports subvolumes vms nut; do
    mkd 0750 root "$NEW/$d"
  done
  for d in shares shares/nfs shares/smb shares/iscsi shares/nvmeof; do
    mkd 0750 root "$NEW/$d"
  done
  mkd 0750 "$caddy_group" "$NEW/caddy"
  touchf 0640 "$caddy_group" "$NEW/caddy/acme.env"
  if [ -n "$sshd_default" ] && [ -f "$sshd_default" ]; then
    touchf 0644 root "$NEW/sshd_override.conf"
    if [ ! -s "$NEW/sshd_override.conf" ]; then
      cp -- "$sshd_default" "$NEW/sshd_override.conf"
      chmod 0644 -- "$NEW/sshd_override.conf"
    fi
  fi
}

write_marker() {
  local marker="$NEW/.state-migrated"
  local how=$1
  [ -e "$marker" ] && return 0
  printf 'migrated=%s\nfrom=%s\nto=%s\nhow=%s\nrollback=%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$OLD" "$NEW" "$how" \
    "atnas-migrate-state --revert (engine stopped)" >"$marker"
  chmod 0644 -- "$marker" 2>/dev/null || true
}

# Refusal: nothing has moved. Explain the door and how to open it.
refuse_exit() {
  local old_kind=$1 new_kind=$2
  cat >&2 <<EOF
atnas-migrate-state: REFUSED — the state rename is a one-way door.

  data:  $OLD  ($old_kind) — left exactly as it is
  new:   $NEW  ($new_kind) — not created, nothing moved

This generation reads $NEW, but approving the move is a deliberate act:
a generation that predates atnas-migrate-state cannot read the moved state,
and a symlink at $OLD would make the pre-rebrand engine fail with
238/STATE_DIRECTORY (incident 1: no engine, so every TCP port is dropped).

Approve it once, for a release whose engine reads $NEW:
    # /etc/nixos/custom.nix
    services.atnas.stateMigration.acceptStateRename = true;
then rebuild. For a drill outside NixOS:
    ATNAS_STATE_ACCEPT_RENAME=1 atnas-migrate-state --accept-rename

Nothing was moved, so the pre-rebrand generation still starts normally. This
unit is Requires=-ed by the engine, so the candidate generation does NOT start
its engine; the update transaction health-checks and rolls back.
EOF
  exit 3
}

conflict_exit() {
  local old_kind=$1 new_kind=$2 new_has_files=$3
  cat >&2 <<EOF
atnas-migrate-state: CONFLICT — refusing to rename, nothing was changed.

  old path: $OLD  ($old_kind)
  new path: $NEW  ($new_kind, holds_state=$new_has_files)

Both paths exist with content. Picking one silently could log every user out
(auth.json), lose audit history (audit.log) or resurrect a stale update
transaction. Merging them is not this script's decision to make.

How to resolve (engine stopped, console or SSH):
  * $OLD holds the real state and $NEW holds only a skeleton with no files:
      rmdir -p or find/rmdir the empty tree, then re-run with --accept-rename
  * both hold data: copy the missing files from $NEW into $OLD yourself, verify
    audit.log and auth.json, remove $NEW, then re-run with --accept-rename.
    Do not delete either audit.log; do not merge auth.json.
  * $NEW is what you want to keep and $OLD is stale: move it aside, do not
    delete it, and re-run.
EOF
  exit 4
}

# Remove a directory tree that tree_has_files() proved holds no files and no
# symlinks. rmdir (not rm -rf) so anything unexpected stops us instead of
# being deleted.
remove_empty_tree() {
  local dir=$1
  find "$dir" -mindepth 1 -depth -type d -exec rmdir -- {} + 2>/dev/null || true
  rmdir -- "$dir" 2>/dev/null \
    || die "could not remove the empty skeleton at $dir; resolve it by hand (it is NOT safe to delete blindly)"
}

do_migrate() {
  [ -d "$OLD" ] || die "internal: migrate decided but $OLD is not a directory"
  same_filesystem "$OLD" "$(dirname -- "$NEW")" \
    || die "$OLD and $NEW are on different filesystems; a move would not be atomic. Move the data by hand with the engine stopped, then re-run."
  log "renaming $OLD -> $NEW (single rename(2), same filesystem)"
  mv -T -- "$OLD" "$NEW"
  # Make the rename durable before a state-owning unit starts writing.
  sync -f -- "$(dirname -- "$NEW")" 2>/dev/null || sync || true
  log "state is now at $NEW (the old path does not exist; never make it a symlink)"
}

move_siblings() {
  local suffix old new
  for suffix in "${SIBLINGS[@]}"; do
    old="$OLD-$suffix"
    new="$NEW-$suffix"
    if [ -d "$old" ] && [ ! -e "$new" ] && [ ! -L "$new" ]; then
      if same_filesystem "$old" "$(dirname -- "$new")"; then
        if mv -T -- "$old" "$new"; then
          log "moved $old -> $new"
        else
          warn "could not move $old; it is regenerable and left in place"
        fi
      else
        warn "$old is on another filesystem; left in place (regenerable)"
      fi
    fi
  done
}

revert_mode() {
  local old_kind new_kind
  old_kind=$(classify_path "$OLD" "$NEW")
  new_kind=$(classify_path "$NEW" "$OLD")
  log "revert: old=$OLD ($old_kind) new=$NEW ($new_kind)"
  [ "$new_kind" = dir ] || die "nothing to revert: $NEW is not a directory ($new_kind)"
  [ "$old_kind" = absent ] || die "cannot revert: $OLD already exists ($old_kind). Resolve it by hand."
  same_filesystem "$NEW" "$(dirname -- "$OLD")" \
    || die "$NEW and $OLD are on different filesystems; a move would not be atomic"
  mv -T -- "$NEW" "$OLD"
  sync -f -- "$(dirname -- "$OLD")" 2>/dev/null || sync || true
  for suffix in "${SIBLINGS[@]}"; do
    if [ -d "$NEW-$suffix" ] && [ ! -e "$OLD-$suffix" ]; then
      mv -T -- "$NEW-$suffix" "$OLD-$suffix" || warn "could not revert $NEW-$suffix"
    fi
  done
  log "reverted: state is back at $OLD; a pre-rebrand generation can start"
}

status_mode() {
  local old_kind new_kind has_files action
  old_kind=$(classify_path "$OLD" "$NEW")
  new_kind=$(classify_path "$NEW" "$OLD")
  has_files=$(tree_has_files "$NEW")
  action=$(decide_state_migration "$old_kind" "$new_kind" "$has_files" "$ACCEPT")
  printf 'old=%s kind=%s\nnew=%s kind=%s holds_state=%s\naccept=%s\nwould=%s\n' \
    "$OLD" "$old_kind" "$NEW" "$new_kind" "$has_files" "$ACCEPT" "$action"
}

main() {
  if [ "$MODE" = revert ]; then
    revert_mode
    return 0
  fi
  if [ "$MODE" = status ]; then
    status_mode
    return 0
  fi

  local old_kind new_kind has_files action attempt=0
  while :; do
    old_kind=$(classify_path "$OLD" "$NEW")
    new_kind=$(classify_path "$NEW" "$OLD")
    has_files=$(tree_has_files "$NEW")
    action=$(decide_state_migration "$old_kind" "$new_kind" "$has_files" "$ACCEPT")
    log "old=$OLD ($old_kind) new=$NEW ($new_kind) holds_state=$has_files -> $action"

    case "$action" in
      already | fresh | migrate | adopt-empty | refuse | conflict) break ;;
      heal-old-link)
        # The broken layout an earlier build of this migration produced: data
        # already at NEW, and a symlink at OLD. A symlink is never a valid
        # state path (238 for the pre-rebrand engine), and the data is where
        # this generation needs it, so the link goes.
        attempt=$((attempt + 1))
        [ "$attempt" -le 2 ] || die "could not heal $OLD"
        rm -f -- "$OLD"
        log "removed the stale symlink at $OLD (systemd refuses StateDirectory= on a symlink, status 238; the data is at $NEW)"
        continue
        ;;
      heal-new-link)
        # NEW must be a real directory, and a symlink to OLD means the data is
        # safely at OLD. Drop the link and decide again.
        attempt=$((attempt + 1))
        [ "$attempt" -le 2 ] || die "could not heal $NEW"
        rm -f -- "$NEW"
        log "removed the symlink at $NEW (systemd refuses StateDirectory= on a symlink, status 238)"
        continue
        ;;
      *) die "internal: unknown action '$action'" ;;
    esac
  done

  case "$action" in
    fresh)
      log "fresh install: creating the state layout at $NEW"
      ensure_layout "$SSHD_DEFAULT"
      write_marker "fresh-install"
      ;;
    already)
      log "state already at $NEW; nothing to move"
      ensure_layout "$SSHD_DEFAULT"
      move_siblings
      write_marker "already-migrated"
      ;;
    migrate)
      do_migrate
      ensure_layout "$SSHD_DEFAULT"
      move_siblings
      write_marker "atomic-rename"
      ;;
    adopt-empty)
      # A previous attempt left an empty skeleton at NEW (no files, no links).
      # It holds no state, so it can go; then the real state can move in.
      log "removing the empty state skeleton at $NEW (no files, no symlinks)"
      remove_empty_tree "$NEW"
      do_migrate
      ensure_layout "$SSHD_DEFAULT"
      move_siblings
      write_marker "atomic-rename after empty-skeleton self-heal"
      ;;
    refuse) refuse_exit "$old_kind" "$new_kind" ;;
    conflict) conflict_exit "$old_kind" "$new_kind" "$has_files" ;;
  esac

  log "state ready at $NEW"
}

# Allow the test to source the pure functions without running main().
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
