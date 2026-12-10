#!/usr/bin/env bash
# ATNAS Linux build environment bootstrap (WSL2 / Ubuntu 24.04)
# Installs: build deps, Rust 1.99.1 (rustfmt+clippy), Node 22
set -u

export DEBIAN_FRONTEND=noninteractive

echo "== apt =="
apt-get update -qq
apt-get install -y -qq build-essential pkg-config libssl-dev curl ca-certificates git unzip xz-utils >/dev/null
echo "apt rc=$?"

echo "== rustup =="
if [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --default-toolchain 1.99.1 --component rustfmt --component clippy >/dev/null 2>&1
  echo "rustup rc=$?"
fi
# shellcheck disable=SC1091
. "$HOME/.cargo/env" 2>/dev/null || true
echo -n "rustc: "; rustc --version 2>&1 || echo MISSING
echo -n "cargo: "; cargo --version 2>&1 || echo MISSING

echo "== node 22 =="
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/ns.sh && bash /tmp/ns.sh >/dev/null 2>&1
  apt-get install -y -qq nodejs >/dev/null 2>&1
fi
echo -n "node: "; node --version 2>&1 || echo MISSING
echo -n "npm:  "; npm --version 2>&1 || echo MISSING
echo -n "cc:   "; cc --version 2>&1 | head -1
