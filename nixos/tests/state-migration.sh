#!/usr/bin/env bash
# Tests for nixos/scripts/atnas-migrate-state.sh (issue #12, item 4).
#
# Two layers:
#   1. the pure decision function, exhaustively over the four required states
#      (fresh / old-only / new-only / both) plus the symlink cases;
#   2. the filesystem behaviour against throwaway directories: the "both
#      present" case must exit non-zero and leave BOTH trees untouched (it must
#      never merge, never pick one silently), and the happy paths must preserve
#      the files and leave the old path as a symlink.
#
# Usage: bash state-migration.sh <path-to-atnas-migrate-state.sh>
# Wired as `nix build .#checks.x86_64-linux.state-migration`.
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
expect_action dir absent migrate "upgrade: only the old dir exists"
expect_action absent dir adopt "new dir already there, old path gone"
expect_action symlink-new dir already "idempotent re-run after migration"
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

# ── 1. fresh install: both missing ───────────────────────────────────────
W="$work/fresh"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
if run_migrate "$OLD" "$NEW"; then
  [ -d "$NEW" ] && ok "fresh: created $NEW" || bad "fresh: $NEW missing"
  [ -L "$OLD" ] && [ "$(readlink "$OLD")" = "$NEW" ] && ok "fresh: old path is a symlink to new" \
    || bad "fresh: old path is not a symlink to new"
  [ -f "$NEW/.migrated-from-nasty" ] && ok "fresh: migration marker written" || bad "fresh: marker missing"
else
  bad "fresh: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if run_migrate "$OLD" "$NEW"; then ok "fresh: second run is a no-op"; else bad "fresh: second run failed"; fi

# ── 2. upgrade: old-only, with data that must survive ────────────────────
W="$work/upgrade"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD/vms" "$OLD/reports"
printf 'audit-history\n' >"$OLD/audit.log"
printf 'disk\n' >"$OLD/vms/disk0.img"
printf 'report\n' >"$OLD/reports/r1.txt"
chmod 0600 "$OLD/audit.log"
if run_migrate "$OLD" "$NEW"; then
  [ -f "$NEW/audit.log" ] && [ "$(cat "$NEW/audit.log")" = audit-history ] \
    && ok "upgrade: audit.log moved intact" || bad "upgrade: audit.log lost or changed"
  [ "$(stat -c %a "$NEW/audit.log")" = 600 ] && ok "upgrade: audit.log mode preserved" \
    || bad "upgrade: audit.log mode changed to $(stat -c %a "$NEW/audit.log" 2>/dev/null)"
  [ -f "$NEW/vms/disk0.img" ] && [ "$(cat "$NEW/vms/disk0.img")" = disk ] \
    && ok "upgrade: nested vms/ content moved" || bad "upgrade: vms/ content lost"
  [ -L "$OLD" ] && ok "upgrade: old path kept as a symlink" || bad "upgrade: old path is not a symlink"
  [ "$(cat "$OLD/audit.log")" = audit-history ] && ok "upgrade: reads through the old path still work" \
    || bad "upgrade: old path does not resolve"
  [ -d "$NEW/shares/nfs" ] && [ -d "$NEW/caddy" ] && ok "upgrade: tmpfiles layout recreated" \
    || bad "upgrade: state layout incomplete"
else
  bad "upgrade: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if run_migrate "$OLD" "$NEW"; then ok "upgrade: re-run after migration is a no-op"; else bad "upgrade: re-run failed"; fi

# ── 3. new-only: old path already gone ───────────────────────────────────
W="$work/adopt"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$NEW"; printf 'x\n' >"$NEW/settings.json"
if run_migrate "$OLD" "$NEW"; then
  [ -L "$OLD" ] && ok "adopt: compatibility link recreated" || bad "adopt: link not recreated"
  [ -f "$NEW/settings.json" ] && ok "adopt: existing new state untouched" || bad "adopt: new state damaged"
else
  bad "adopt: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 4. BOTH present: must refuse and change nothing ──────────────────────
W="$work/conflict"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW"
printf 'old-audit\n' >"$OLD/audit.log"
printf 'new-audit\n' >"$NEW/audit.log"
printf 'old-auth\n' >"$OLD/auth.json"
if run_migrate "$OLD" "$NEW"; then
  bad "conflict: script exited 0 — it must refuse"
else
  ok "conflict: script refused (non-zero exit)"
fi
grep -qi 'CONFLICT' "$work/out.log" && ok "conflict: refusal reported as CONFLICT" \
  || bad "conflict: no CONFLICT diagnostic: $(tr '\n' ' ' <"$work/out.log")"
[ -d "$OLD" ] && [ ! -L "$OLD" ] && ok "conflict: old path left untouched (still a real dir)" \
  || bad "conflict: old path was modified"
[ "$(cat "$OLD/audit.log")" = old-audit ] && [ "$(cat "$NEW/audit.log")" = new-audit ] \
  && ok "conflict: neither audit.log was overwritten or merged" \
  || bad "conflict: a log was overwritten (silent merge!)"
[ ! -e "$NEW/.migrated-from-nasty" ] && ok "conflict: no marker written" || bad "conflict: marker written anyway"
[ ! -e "$NEW/shares" ] && ok "conflict: new tree not restructured" || bad "conflict: new tree was restructured"

# ── 5. interrupted migration leaves BOTH -> next run refuses ─────────────
W="$work/interrupted"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW"
printf 'old\n' >"$OLD/version"
if run_migrate "$OLD" "$NEW"; then
  bad "interrupted: script exited 0 — it must refuse the half-migrated state"
else
  ok "interrupted: half-migrated state refused instead of continuing"
fi

if [ "$fails" -ne 0 ]; then
  printf '\n%d check(s) FAILED\n' "$fails" >&2
  exit 1
fi
printf '\nall state-migration checks passed\n'
