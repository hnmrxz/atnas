#!/usr/bin/env bash
# Tests for nixos/scripts/atnas-migrate-state.sh (issue #12, item 4).
#
# CONTRACT (the script's header carries the full decision record):
#   The rename /var/lib/nasty -> /var/lib/atnas is a ONE-WAY DOOR and is
#   OPT-IN. Without approval the script moves nothing and exits 3; the engine
#   unit is Requires=-ed on it, so the candidate generation does not start its
#   engine and the update transaction rolls back to the pre-rename generation.
#
#   The new path must be a REAL DIRECTORY: systemd refuses StateDirectory= on a
#   symlink with 238/STATE_DIRECTORY, and the pre-rebrand units declare
#   StateDirectory=nasty, which is incident 1 (no engine => every TCP port
#   dropped). The script never creates a symlink and heals one it finds.
#
#   The move itself is a single same-filesystem rename(2): atomic, idempotent,
#   never copy+delete, never merge. A conflict changes nothing.
#
# Usage: bash state-migration.sh <path-to-atnas-migrate-state.sh>
set -uo pipefail

MIGRATE=${1:?usage: state-migration.sh <atnas-migrate-state.sh>}
# shellcheck disable=SC1090
source "$MIGRATE"

fails=0
ok() { printf 'ok   %s\n' "$*"; }
bad() { printf 'FAIL %s\n' "$*" >&2; fails=$((fails + 1)); }

expect_action() { # old_kind new_kind new_has_files accept want label
  local got
  got=$(decide_state_migration "$1" "$2" "$3" "$4")
  if [ "$got" = "$5" ]; then
    ok "decide($1,$2,has_files=$3,accept=$4) = $got ($6)"
  else
    bad "decide($1,$2,has_files=$3,accept=$4) = $got, want $5 ($6)"
  fi
}

echo "== decision table =="
expect_action absent absent no 0 fresh "fresh install: both missing"
expect_action absent absent no 1 fresh "fresh install, approved: same thing"
expect_action absent dir no 0 already "already renamed: idempotent no-op"
expect_action symlink-target dir no 0 heal-old-link "old path is the 238-trap symlink"
expect_action dir absent no 0 refuse "upgrade without approval: refuse, move nothing"
expect_action dir absent no 1 migrate "upgrade with approval: atomic rename"
expect_action dir dir no 1 adopt-empty "NEW is an empty skeleton: heal, then rename"
expect_action dir dir no 0 refuse "empty skeleton without approval: refuse"
expect_action dir dir yes 1 conflict "BOTH populated: never merge, never pick"
expect_action dir dir yes 0 conflict "BOTH populated, approved: still refuse"
expect_action dir symlink-target no 1 heal-new-link "NEW is a symlink to OLD: 238, heal"
expect_action dir symlink-target no 0 heal-new-link "ditto without approval"
expect_action dir symlink-other no 1 conflict "NEW points somewhere else"
expect_action symlink-target absent no 0 conflict "dangling old symlink"
expect_action symlink-other dir no 0 conflict "old symlink points somewhere else"
expect_action absent symlink-target no 0 conflict "NEW symlink without data at OLD"
expect_action other absent no 1 conflict "old path is not a directory"
expect_action dir other no 1 conflict "NEW is not a directory"

echo "== classify_path =="
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/classify/real"
printf 'x\n' >"$work/classify/file"
ln -s "$work/classify/real" "$work/classify/link-target"
ln -s "$work/classify/missing" "$work/classify/link-other"
[ "$(classify_path "$work/classify/absent" "$work/classify/real")" = absent ] \
  && ok "classify: missing path is absent" || bad "classify: missing path"
[ "$(classify_path "$work/classify/real" "$work/classify/real")" = dir ] \
  && ok "classify: directory" || bad "classify: directory"
[ "$(classify_path "$work/classify/file" "$work/classify/real")" = other ] \
  && ok "classify: regular file is 'other'" || bad "classify: regular file"
[ "$(classify_path "$work/classify/link-target" "$work/classify/real")" = symlink-target ] \
  && ok "classify: symlink to the expected target" || bad "classify: symlink-target"
[ "$(classify_path "$work/classify/link-other" "$work/classify/real")" = symlink-other ] \
  && ok "classify: symlink elsewhere" || bad "classify: symlink-other"

echo "== filesystem helpers =="
if same_filesystem "$work" "$work/classify"; then
  ok "same_filesystem: same directory tree is the same device"
else
  bad "same_filesystem: same directory tree reported different devices"
fi
if same_filesystem /proc /tmp; then
  bad "same_filesystem: /proc and /tmp should differ (cross-device must be detectable)"
else
  ok "same_filesystem: detects a different device"
fi
mkdir -p "$work/tree/empty/sub/deeper"
[ "$(tree_has_files "$work/tree/empty")" = no ] && ok "tree_has_files: empty skeleton" \
  || bad "tree_has_files: empty skeleton"
mkdir -p "$work/tree/full/sub" && printf 'x\n' >"$work/tree/full/sub/f"
[ "$(tree_has_files "$work/tree/full")" = yes ] && ok "tree_has_files: a nested file counts" \
  || bad "tree_has_files: nested file"
mkdir -p "$work/tree/link" && ln -s /nonexistent "$work/tree/link/l"
[ "$(tree_has_files "$work/tree/link")" = yes ] && ok "tree_has_files: a symlink counts as state" \
  || bad "tree_has_files: symlink"

run_migrate() { # old new [sshd_default]
  ATNAS_STATE_OLD="$1" ATNAS_STATE_NEW="$2" bash "$MIGRATE" "${3:-}" >"$work/out.log" 2>&1
}
run_migrate_accept() { # old new [sshd_default]
  ATNAS_STATE_OLD="$1" ATNAS_STATE_NEW="$2" ATNAS_STATE_ACCEPT_RENAME=1 \
    bash "$MIGRATE" "${3:-}" >"$work/out.log" 2>&1
}

# ── 1. fresh install ─────────────────────────────────────────────────────
W="$work/fresh"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$(dirname "$OLD")"
if run_migrate "$OLD" "$NEW"; then
  [ -d "$NEW" ] && ok "fresh: created the state tree at the new path" || bad "fresh: $NEW missing"
  [ ! -L "$NEW" ] && ok "fresh: the new path is a REAL directory, not a symlink" \
    || bad "fresh: new path is a symlink (StateDirectory= would fail with 238)"
  [ ! -e "$OLD" ] && ok "fresh: no old-path shim was created" || bad "fresh: created $OLD"
  [ -f "$NEW/.state-migrated" ] && ok "fresh: migration marker written" || bad "fresh: marker missing"
  [ -d "$NEW/shares/nfs" ] && [ -d "$NEW/caddy" ] && ok "fresh: layout created" \
    || bad "fresh: layout incomplete"
else
  bad "fresh: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if run_migrate "$OLD" "$NEW"; then ok "fresh: second run is a no-op"; else bad "fresh: second run failed"; fi

# ── 2. upgrade WITHOUT approval: refuse, move nothing ────────────────────
W="$work/refuse"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD/vms" "$OLD/reports"
printf 'audit-history\n' >"$OLD/audit.log"
printf 'disk\n' >"$OLD/vms/disk0.img"
chmod 0600 "$OLD/audit.log"
if run_migrate "$OLD" "$NEW"; then
  bad "refuse: script exited 0 — it must refuse without approval"
else
  [ "$?" -eq 3 ] && ok "refuse: exit code 3 (documented refusal)" \
    || bad "refuse: unexpected exit code $?"
fi
grep -q 'REFUSED' "$work/out.log" && ok "refuse: refusal reported as REFUSED" \
  || bad "refuse: no REFUSED diagnostic"
grep -q 'acceptStateRename' "$work/out.log" && ok "refuse: names the option that opens the door" \
  || bad "refuse: does not say how to approve"
[ -f "$OLD/audit.log" ] && [ "$(cat "$OLD/audit.log")" = audit-history ] \
  && ok "refuse: the data did not move" || bad "refuse: the data moved"
[ "$(stat -c %a "$OLD/audit.log")" = 600 ] && ok "refuse: mode preserved" \
  || bad "refuse: mode changed"
[ ! -e "$NEW" ] && ok "refuse: the new path was not created" || bad "refuse: created $NEW"
[ -d "$OLD/shares" ] && bad "refuse: layout was created anyway" || ok "refuse: no layout side effects"

# ── 3. upgrade WITH approval: atomic rename ──────────────────────────────
printf 'PasswordAuthentication yes\n' >"$work/sshd-default"
if run_migrate_accept "$OLD" "$NEW" "$work/sshd-default"; then
  [ -d "$NEW" ] && [ ! -L "$NEW" ] && ok "migrate: real directory at the new path" \
    || bad "migrate: new path is not a real directory"
  [ ! -e "$OLD" ] && [ ! -L "$OLD" ] && ok "migrate: the old path is gone (no symlink left behind)" \
    || bad "migrate: old path still exists"
  [ "$(cat "$NEW/audit.log")" = audit-history ] && ok "migrate: audit history moved intact" \
    || bad "migrate: audit history lost"
  [ "$(stat -c %a "$NEW/audit.log")" = 600 ] && ok "migrate: audit.log mode preserved" \
    || bad "migrate: audit.log mode changed"
  [ -f "$NEW/vms/disk0.img" ] && ok "migrate: nested state intact" || bad "migrate: nested state lost"
  [ -f "$NEW/.state-migrated" ] && ok "migrate: marker written" || bad "migrate: marker missing"
  grep -q '^from=/var/lib/nasty$' "$NEW/.state-migrated" 2>/dev/null \
    || grep -q "^from=.*nasty$" "$NEW/.state-migrated" \
    && ok "migrate: marker records the source path" || bad "migrate: marker does not record the source"
  [ -d "$NEW/shares/nfs" ] && [ -d "$NEW/caddy" ] && ok "migrate: layout recreated at the new path" \
    || bad "migrate: layout incomplete"
  [ -s "$NEW/sshd_override.conf" ] && ok "migrate: sshd override seeded" \
    || bad "migrate: sshd override missing"
else
  bad "migrate: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi
grep -q 'rename(2)' "$work/out.log" && ok "migrate: log says it was a rename, not a copy" \
  || bad "migrate: log does not describe the move"
if run_migrate "$OLD" "$NEW"; then ok "migrate: re-run is a no-op"; else bad "migrate: re-run failed"; fi
[ -d "$NEW" ] && [ ! -e "$OLD" ] && ok "migrate: re-run changed nothing" \
  || bad "migrate: re-run moved things"

# ── 4. SELF-HEAL: the broken layout an earlier build left behind ─────────
W="$work/selfheal"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$NEW"; printf 'migrated-audit\n' >"$NEW/audit.log"
ln -s "$NEW" "$OLD"                     # exactly what the broken build left behind
if run_migrate "$OLD" "$NEW"; then
  [ ! -L "$OLD" ] && ok "self-heal: the 238-trap symlink is gone" \
    || bad "self-heal: the symlink is still there (rollback would fail with 238)"
  [ "$(cat "$NEW/audit.log")" = migrated-audit ] && [ ! -L "$NEW" ] \
    && ok "self-heal: data intact at a real new path" || bad "self-heal: data lost"
  grep -q '238' "$work/out.log" && ok "self-heal: the log explains why" || bad "self-heal: silent"
else
  bad "self-heal: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 5. SELF-HEAL: an empty skeleton at NEW (a failed earlier attempt) ────
W="$work/skeleton"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW/reports" "$NEW/shares/nfs" "$NEW/caddy"
printf 'real\n' >"$OLD/audit.log"
if run_migrate_accept "$OLD" "$NEW"; then
  [ "$(cat "$NEW/audit.log")" = real ] && ok "skeleton: the real state moved in" \
    || bad "skeleton: real state not at the new path"
  [ -d "$NEW/shares/nfs" ] && [ ! -e "$OLD" ] && ok "skeleton: skeleton healed and old path gone" \
    || bad "skeleton: layout/old path wrong"
else
  bad "skeleton: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

W="$work/skeleton-refuse"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW/empty-sub"
printf 'real\n' >"$OLD/audit.log"
if run_migrate "$OLD" "$NEW"; then
  bad "skeleton-refuse: script exited 0 without approval"
else
  ok "skeleton-refuse: refused without approval"
fi
[ "$(cat "$OLD/audit.log")" = real ] && [ -d "$NEW/empty-sub" ] \
  && ok "skeleton-refuse: nothing moved or removed" || bad "skeleton-refuse: state changed"

# ── 6. NEW is a symlink (must never survive; StateDirectory= needs a dir) ─
W="$work/newlink"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD"; printf 'kept\n' >"$OLD/audit.log"
mkdir -p "$W/var/lib/elsewhere"; ln -s "$OLD" "$NEW"
if run_migrate_accept "$OLD" "$NEW"; then
  [ ! -L "$NEW" ] && [ -d "$NEW" ] && ok "new-link: healed into a real directory" \
    || bad "new-link: still a symlink"
  [ "$(cat "$NEW/audit.log")" = kept ] && ok "new-link: data intact" || bad "new-link: data lost"
else
  bad "new-link: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 7. BOTH present with data: refuse and change nothing ─────────────────
W="$work/conflict"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$NEW"
printf 'old-audit\n' >"$OLD/audit.log"
printf 'new-audit\n' >"$NEW/audit.log"
if run_migrate_accept "$OLD" "$NEW"; then
  bad "conflict: script exited 0 — it must refuse"
else
  ok "conflict: script refused (non-zero exit)"
fi
grep -qi 'CONFLICT' "$work/out.log" && ok "conflict: refusal reported as CONFLICT" \
  || bad "conflict: no CONFLICT diagnostic"
[ "$(cat "$OLD/audit.log")" = old-audit ] && [ "$(cat "$NEW/audit.log")" = new-audit ] \
  && ok "conflict: neither audit.log overwritten or merged" || bad "conflict: a log was overwritten"
[ ! -e "$NEW/.state-migrated" ] && ok "conflict: no marker written" || bad "conflict: marker written anyway"

# ── 8. dangling symlink at OLD is a conflict, not a guess ────────────────
W="$work/dangling"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$(dirname "$OLD")"; ln -s "$W/nowhere" "$OLD"
if run_migrate_accept "$OLD" "$NEW"; then
  bad "dangling: script exited 0"
else
  ok "dangling: refused"
fi
[ ! -e "$NEW" ] && ok "dangling: nothing created" || bad "dangling: created $NEW"

# ── 9. --revert moves the data back for a pre-rename generation ──────────
W="$work/revert"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$NEW"; printf 'reverted-audit\n' >"$NEW/audit.log"
if ATNAS_STATE_OLD="$OLD" ATNAS_STATE_NEW="$NEW" bash "$MIGRATE" --revert >"$work/out.log" 2>&1; then
  [ -d "$OLD" ] && [ ! -L "$OLD" ] && [ "$(cat "$OLD/audit.log")" = reverted-audit ] \
    && ok "revert: state moved back to a real old path" || bad "revert: state not back"
  [ ! -e "$NEW" ] && ok "revert: the new path is gone" || bad "revert: new path still there"
else
  bad "revert: failed: $(tr '\n' ' ' <"$work/out.log")"
fi
if ATNAS_STATE_OLD="$OLD" ATNAS_STATE_NEW="$NEW" bash "$MIGRATE" --revert >"$work/out.log" 2>&1; then
  bad "revert: second revert should fail (nothing to revert)"
else
  ok "revert: second revert refuses instead of guessing"
fi

# ── 10. sibling state directories move with the state ───────────────────
W="$work/siblings"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD" "$OLD-maintenance-caddy" "$OLD-recovery/abc"
printf 'x\n' >"$OLD/audit.log"
printf 'cert\n' >"$OLD-maintenance-caddy/leaf.crt"
printf 'staged\n' >"$OLD-recovery/abc/state.json"
if run_migrate_accept "$OLD" "$NEW"; then
  [ -f "$NEW-maintenance-caddy/leaf.crt" ] && ok "siblings: maintenance caddy state moved" \
    || bad "siblings: maintenance caddy state left behind"
  [ -f "$NEW-recovery/abc/state.json" ] && ok "siblings: recovery workspace moved" \
    || bad "siblings: recovery workspace left behind"
else
  bad "siblings: script failed: $(tr '\n' ' ' <"$work/out.log")"
fi

# ── 11. --status is read-only and says what would happen ────────────────
W="$work/status"; OLD="$W/var/lib/nasty"; NEW="$W/var/lib/atnas"
mkdir -p "$OLD"; printf 'x\n' >"$OLD/audit.log"
if ATNAS_STATE_OLD="$OLD" ATNAS_STATE_NEW="$NEW" bash "$MIGRATE" --status >"$work/status.log" 2>&1; then
  grep -q 'would=refuse' "$work/status.log" && ok "status: unapproved says would=refuse" \
    || bad "status: wrong prediction: $(tr '\n' ' ' <"$work/status.log")"
else
  bad "status: failed"
fi
[ -f "$OLD/audit.log" ] && [ ! -e "$NEW" ] && ok "status: changed nothing" || bad "status: changed state"
if ATNAS_STATE_OLD="$OLD" ATNAS_STATE_NEW="$NEW" ATNAS_STATE_ACCEPT_RENAME=1 \
  bash "$MIGRATE" --status >"$work/status.log" 2>&1; then
  grep -q 'would=migrate' "$work/status.log" && ok "status: approved says would=migrate" \
    || bad "status: wrong approved prediction"
else
  bad "status: failed with approval"
fi

echo
if [ "$fails" -eq 0 ]; then echo "state-migration: all checks passed"; else echo "state-migration: $fails FAILED"; fi
exit $((fails > 0 ? 1 : 0))
