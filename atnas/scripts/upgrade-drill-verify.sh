#!/usr/bin/env bash
# Read-only upgrade verification for the ATNAS rebrand (issue #12).
#
# Run this ON THE APPLIANCE before and after an upgrade (and after a rollback)
# to produce the evidence that goes into the drill log. It changes nothing: no
# writes, no restarts, no nft edits. Every check prints OK/FAIL and the script
# exits non-zero if any check fails.
#
#   sudo bash atnas/scripts/upgrade-drill-verify.sh 2>&1 \
#     | tee /root/drill-$(date +%F-%H%M).log
#
# Optional:
#   ATNAS_SESSION_TOKEN=<token>   adds the cookie-compatibility check: the token
#                                 (from a fresh login) is presented under both
#                                 the new and the pre-rebrand cookie name.
#   ATNAS_EXPECT=upgraded|rolled-back
#                                 which generation is running (default:
#                                 upgraded). After a rollback the pre-rebrand
#                                 unit/table names are the expected ones.
#
# See atnas/scripts/upgrade-drill.md for the full procedure (including the
# rollback and the "both state dirs present" negative drill).
set -uo pipefail

EXPECT=${ATNAS_EXPECT:-upgraded}
case "$EXPECT" in
  upgraded) ENGINE_UNIT=atnas-engine; OLD_UNIT=nasty-engine; TABLE=atnas; OTHER_TABLE=nasty ;;
  rolled-back) ENGINE_UNIT=nasty-engine; OLD_UNIT=atnas-engine; TABLE=nasty; OTHER_TABLE=atnas ;;
  *) echo "ATNAS_EXPECT must be 'upgraded' or 'rolled-back'" >&2; exit 2 ;;
esac

PASS=0
FAIL=0
ok() { printf 'OK   %s\n' "$*"; PASS=$((PASS + 1)); }
bad() { printf 'FAIL %s\n' "$*"; FAIL=$((FAIL + 1)); }
have() { command -v "$1" >/dev/null 2>&1; }
section() { printf '\n== %s ==\n' "$*"; }

printf 'ATNAS upgrade drill verification (expecting the %s generation)\n' "$EXPECT"

section "state directory migration (item 4)"
# The ONLY layout that works. An earlier migration left /var/lib/nasty as a
# symlink to /var/lib/atnas, and systemd refuses `StateDirectory=` on a symlink
# (status 238/STATE_DIRECTORY). The engine then cannot start - and because the
# engine is what opens the SSH port at runtime, the firewall's baseline policy
# drop closes every TCP port while ping still answers. That is outage 1; this
# check used to REQUIRE the broken layout, which is worse than not checking.
if [ -L /var/lib/nasty ]; then
  bad "/var/lib/nasty is a SYMLINK -> $(readlink /var/lib/nasty) -- systemd StateDirectory= refuses this (238); the engine cannot start"
elif [ -d /var/lib/nasty ]; then
  ok "/var/lib/nasty is a real directory (the only layout StateDirectory= accepts)"
else
  bad "/var/lib/nasty is missing"
fi
if [ -e /var/lib/atnas ]; then
  bad "/var/lib/atnas exists -- the state path is NOT renamed; data there is invisible to the engine"
else
  ok "/var/lib/atnas is absent (the state path is not renamed)"
fi
[ -f /var/lib/nasty/.migrated-from-nasty ] \
  && ok "migration marker: $(tr '\n' ' ' </var/lib/nasty/.migrated-from-nasty)" \
  || bad "migration marker missing"
if [ "$EXPECT" = upgraded ]; then
  if systemctl show -p Result --value atnas-migrate-state.service 2>/dev/null | grep -qx success; then
    ok "atnas-migrate-state.service result=success"
  else
    bad "atnas-migrate-state.service is not in success state"
  fi
fi
for f in audit.log settings.json; do
  if [ -f "/var/lib/atnas/$f" ]; then
    ok "state file present: /var/lib/atnas/$f (mode $(stat -c %a "/var/lib/atnas/$f"))"
  else
    echo "note: /var/lib/atnas/$f absent (normal on a box that never wrote it)"
  fi
done
[ -f /var/lib/nasty/audit.log ] && [ -f /var/lib/atnas/audit.log ] \
  && ok "reads through the old path still resolve" || bad "old path does not resolve to the state tree"

section "systemd units (item 3)"
[ "$EXPECT" = upgraded ] && {
  for u in atnas-engine atnas-metrics; do
    systemctl cat "$u.service" >/dev/null 2>&1 && ok "$u.service exists" || bad "$u.service missing"
  done
  aliases=$(systemctl show -p Aliases --value atnas-engine.service 2>/dev/null || true)
  # NixOS turns `systemd.services.<name>.aliases` into a symlink in
  # /etc/systemd/system (nixpkgs nixos/lib/systemd-lib.nix), not into an
  # [Install] Alias= line, so the symlink — not the Aliases property — is what
  # makes `systemctl status nasty-engine` work.
  if [ -e /etc/systemd/system/nasty-engine.service ]; then
    ok "/etc/systemd/system/nasty-engine.service exists (alias of $(basename "$(readlink -f /etc/systemd/system/nasty-engine.service)") )"
  else
    bad "/etc/systemd/system/nasty-engine.service missing (systemctl status nasty-engine will fail)"
  fi
  # Alias symlinks are created by NixOS from the aliases option; verify the
  # systemctl surface an operator actually uses.
  for pair in "nasty-engine:atnas-engine" "nasty-metrics:atnas-metrics" \
              "nasty-tailscale:atnas-tailscale" "nasty-watchdog:atnas-watchdog" \
              "nasty-rest-server:atnas-rest-server" "nasty-dhcp-relay:atnas-dhcp-relay"; do
    old=${pair%%:*}; new=${pair##*:}
    if [ -e "/etc/systemd/system/$old.service" ]; then
      resolved=$(systemctl show -p Id --value "$old.service" 2>/dev/null)
      [ "$resolved" = "$new.service" ] && ok "systemctl status $old -> Id=$resolved" \
        || bad "$old.service resolves to '$resolved', expected $new.service"
    else
      echo "note: $old.service alias not present (unit may be optional on this box)"
    fi
  done
}
systemctl is-active --quiet "$ENGINE_UNIT.service" && ok "$ENGINE_UNIT.service active" \
  || bad "$ENGINE_UNIT.service not active"

section "option namespace (item 1)"
if have nixos-option; then
  new_port=$(nixos-option services.atnas.engine.port 2>/dev/null | grep -oE '[0-9]+' | head -1)
  [ "$new_port" = 2137 ] && ok "nixos-option services.atnas.engine.port = 2137" \
    || bad "nixos-option services.atnas.engine.port = '${new_port:-<empty>}'"
  legacy_out=$(nixos-option services.nasty.engine.port 2>&1)
  echo "$legacy_out" | grep -qE '2137' && ok "old option path services.nasty.engine.port still resolves" \
    || bad "old option path services.nasty.engine.port does not resolve"
else
  echo "note: nixos-option not on PATH"
fi
if [ -f /etc/nixos/flake.nix ]; then
  names=$(grep -oE '(nasty|atnas) = sys' /etc/nixos/flake.nix | sed 's/ = sys//' | tr '\n' ' ')
  [ -n "$names" ] && ok "/etc/nixos/flake.nix exposes configuration names: $names" \
    || bad "/etc/nixos/flake.nix has neither nasty nor atnas configuration alias"
fi

section "configuration name alias (item 2)"
if have nix; then
  for name in nasty atnas; do
    if timeout 600 nix eval --raw "/etc/nixos#nixosConfigurations.$name.config.system.stateVersion" >/dev/null 2>&1; then
      ok "nixosConfigurations.$name evaluates"
    else
      bad "nixosConfigurations.$name does not evaluate"
    fi
  done
else
  echo "note: nix not on PATH"
fi

section "firewall table (item 6)"
tables=$(nft list tables 2>/dev/null || true)
echo "$tables" | grep -q "table inet $TABLE" && ok "table inet $TABLE present" \
  || bad "table inet $TABLE missing"
if echo "$tables" | grep -q "table inet $OTHER_TABLE"; then
  # Do NOT delete it from here, and do not tell the operator to. Across the
  # table rename both tables exist, and the one you delete over SSH may be the
  # one currently enforcing - that is outage 2. The safe way to leave exactly
  # one table is a REBOOT into the target generation: the bootloader loads that
  # generation's own nftables config, so no orphan is ever created.
  bad "ORPHANED table inet $OTHER_TABLE still present -- REBOOT into the $EXPECT generation to clear it; never 'nft delete' it over SSH"
else
  ok "table inet $OTHER_TABLE is gone"
fi
nft list table inet "$TABLE" 2>/dev/null | grep -q 'policy drop' \
  && ok "$TABLE table has the fail-closed baseline" || bad "$TABLE table has no policy drop baseline"
nft list table inet "$TABLE" 2>/dev/null | grep -q 'tcp dport 22 accept' \
  && ok "SSH is allowed by the $TABLE table" || bad "SSH rule missing from the $TABLE table"

section "session cookie (item 5)"
if [ -n "${ATNAS_SESSION_TOKEN:-}" ]; then
  for c in atnas_session nasty_session; do
    code=$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: $c=${ATNAS_SESSION_TOKEN}" \
      http://127.0.0.1:2137/api/auth/me 2>/dev/null)
    [ "$code" = 200 ] && ok "cookie $c accepted (HTTP 200)" || bad "cookie $c rejected (HTTP $code)"
  done
else
  echo "note: set ATNAS_SESSION_TOKEN=<token from a fresh login> to check cookie compatibility"
fi

section "branding (item 7)"
echo "note: WebUI assets are served from the store; check the browser tab icon (ATNAS monogram)"
echo "      and the Help menu (github.com/hnmrxz/atnas, no r/NAStyProject) by hand."

section "summary"
printf 'checks passed: %d, failed: %d\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
