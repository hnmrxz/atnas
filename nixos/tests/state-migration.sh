#!/usr/bin/env bash
# Tests for nixos/scripts/atnas-migrate-state.sh (issue #12, item 4).
#
# CONTRACT, after the rollback incident on a real appliance:
#   The state path is NOT renamed. /var/lib/nasty stays a REAL DIRECTORY, because
#   systemd's `StateDirectory=` refuses a symlink (exit status 238) - and the
#   previous generation declares `StateDirectory=nasty`, so a symlink there makes
#   every ROLLBACK fail (the engine cannot start, and since the engine is what
#   opens the SSH port, the box becomes unreachable).
#
# What this script does now:
#   * fresh install  -> create the layout at the one path, no symlink
#   * old-only       -> keep the data where it is, recreate the layout
#   * new-only       -> move the data BACK (it would look lost otherwise)
#   * both           -> refuse, change nothing (never merge, never pick silently)
#   * old is a symlink to a real new -> SELF-HEAL: restore the real directory
#
# Usage: bash state-migration.sh <path-to-atnas-migrate-state.sh>
set -uo pipefail

MIGRATE=${1:?usage: state-migration.sh <atnas-migrate-state.sh>}
# shellcheck disable=SC1090
source "$MIGRATE"

fails=0
ok() { printf 'ok   %s\n' "$*"; }
bad() { printf 'FAIL %s\n' "$*" >&2; fails=$((fails + 1)); }

expect_action() { # old_kind new_kind want label
  local got
  got=$(decide_state_migration "$1" "$2")
  if [ "$got" = "$3" ]; then ok "decide($1,$2) = $got ($4)"; else bad "decide($1,$2) = $got, want $3 ($4)"; fi
}

echo "== decision table =="
expect_action absent absent noop "fresh install: both missing"
expect_action dir absent migrate "old-only (the normal upgrade)"
expect_action absent dir adopt "new only: bring the data back"
expect_action symlink-new dir already "self-heal handles this before the table"
expect_action dir dir conflict "BOTH present: must refuse, never merge"
expect_action dir symlink-other conflict "both present, old is a foreign link"
expect_action symlink-new absent conflict "dangling old symlink"
expect_action symlink-other dir conflict "old points somewhere else"

echo "== filesystem behaviour =="
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

run_migrate() { # old new [sshd_default]
  ATNAS_STATE_OLD="$1" ATNAS_STATE_NEW="$2" bash "$MIGRATE" "${3:-}" >"$work/out.log" 2>&1
}

# ── 1. fresh install ─────────────────────────────────────────────────────
W="$work/fresh"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
if run_migrate "$OLD" "$NEW"; then
  [ -d "$OLD" ] && ok "fresh: created the state tree at the canonical path" || bad "fresh: $OLD missing"
  [ ! -L "$OLD" ] && ok "fresh: the canonical path is a REAL directory, not a symlink" \
    || bad "fresh: canonical path is a symlink (StateDirectory= would fail with 238)"
  [ ! -e "$NEW" ] && ok "fresh: no parallel state tree was created" || bad "fresh: $NEW was created"
  [ -f "$OLD/.migrated-from-nasty" ] && ok "fresh: layout marker written" || bad "fresh: marker missing"
else
  bad "fresh: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if run_migrate "$OLD" "$NEW"; then ok "fresh: second run is a no-op"; else bad "fresh: second run failed"; fi

# ── 2. upgrade: old-only, data must stay put ─────────────────────────────
W="$work/upgrade"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD/vms" "$OLD/reports"
printf 'audit-history\n' >"$OLD/audit.log"
printf 'disk\n' >"$OLD/vms/disk0.img"
chmod 0600 "$OLD/audit.log"
if run_migrate "$OLD" "$NEW"; then
  [ -f "$OLD/audit.log" ] && [ "$(cat "$OLD/audit.log")" = audit-history ] \
    && ok "upgrade: the state stayed where it was" || bad "upgrade: the state moved"
  [ "$(stat -c %a "$OLD/audit.log")" = 600 ] && ok "upgrade: audit.log mode preserved" \
    || bad "upgrade: mode changed to $(stat -c %a "$OLD/audit.log" 2>/dev/null)"
  [ -f "$OLD/vms/disk0.img" ] && ok "upgrade: nested content untouched" || bad "upgrade: nested content lost"
  [ ! -e "$NEW" ] && ok "upgrade: no symlink / parallel tree created" || bad "upgrade: created $NEW"
  [ -d "$OLD/shares/nfs" ] && [ -d "$OLD/caddy" ] && ok "upgrade: layout recreated in place" \
    || bad "upgrade: layout incomplete"
else
  bad "upgrade: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if run_migrate "$OLD" "$NEW"; then ok "upgrade: re-run is a no-op"; else bad "upgrade: re-run failed"; fi

# ── 3. new-only: the data must come BACK ─────────────────────────────────
W="$work/adopt"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$NEW"; printf 'settings\n' >"$NEW/settings.json"; printf 'audit-new\n' >"$NEW/audit.log"
if run_migrate "$OLD" "$NEW"; then
  [ -f "$OLD/settings.json" ] && [ "$(cat "$OLD/settings.json")" = settings ] \
    && ok "adopt: the state was brought back to the canonical path" || bad "adopt: data left at the abandoned path"
  [ -f "$OLD/audit.log" ] && [ "$(cat "$OLD/audit.log")" = audit-new ] \
    && ok "adopt: audit history preserved through the move" || bad "adopt: audit history lost"
  [ ! -e "$NEW" ] && ok "adopt: the abandoned path is gone" || bad "adopt: both paths exist after adopt"
else
  bad "adopt: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 4. SELF-HEAL: the broken layout a previous build produced ────────────
W="$work/selfheal"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$NEW"; printf 'migrated-audit\n' >"$NEW/audit.log"
ln -s "$NEW" "$OLD"                     # exactly what the broken build left behind
if run_migrate "$OLD" "$NEW"; then
  [ -d "$OLD" ] && [ ! -L "$OLD" ] && ok "self-heal: restored a real directory at the canonical path" \
    || bad "self-heal: the symlink is still there (rollback would fail with 238)"
  [ "$(cat "$OLD/audit.log")" = migrated-audit ] && ok "self-heal: data intact" || bad "self-heal: data lost"
  [ ! -e "$NEW" ] && ok "self-heal: the parallel tree is gone" || bad "self-heal: both paths exist"
  grep -qi 'rolling BACK' "$work/out.log" && ok "self-heal: the log says what it did" || bad "self-heal: silent"
else
  bad "self-heal: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 5. BOTH present: must refuse and change nothing ──────────────────────
W="$work/conflict"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW"
printf 'old-audit\n' >"$OLD/audit.log"
printf 'new-audit\n' >"$NEW/audit.log"
if run_migrate "$OLD" "$NEW"; then
  bad "conflict: script exited 0 - it must refuse"
else
  ok "conflict: script refused (non-zero exit)"
fi
grep -qi 'CONFLICT' "$work/out.log" && ok "conflict: refusal reported as CONFLICT" \
  || bad "conflict: no CONFLICT diagnostic"
[ -d "$OLD" ] && [ ! -L "$OLD" ] && ok "conflict: old path untouched" || bad "conflict: old path modified"
[ "$(cat "$OLD/audit.log")" = old-audit ] && [ "$(cat "$NEW/audit.log")" = new-audit ] \
  && ok "conflict: neither audit.log overwritten or merged" || bad "conflict: a log was overwritten"
[ ! -e "$OLD/.migrated-from-nasty" ] && ok "conflict: no marker written" || bad "conflict: marker written anyway"

echo
if [ "$fails" -eq 0 ]; then echo "state-migration: all checks passed"; else echo "state-migration: $fails FAILED"; fi
exit $((fails > 0 ? 1 : 0))
