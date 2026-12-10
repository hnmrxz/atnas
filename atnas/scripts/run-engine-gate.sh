#!/usr/bin/env bash
# ATNAS: run the engine gate inside WSL2 (Linux FS, not /mnt)
set -u
export PATH="$HOME/.cargo/bin:$PATH"

echo "== clone into Linux FS =="
if [ ! -d "$HOME/atnas/.git" ]; then
  cd "$HOME"
  git -c core.autocrlf=false clone --quiet /mnt/e/atnas/atnas atnas
  echo "clone rc=$?"
fi
cd "$HOME/atnas" || exit 1
git checkout --quiet atnas/a0.5-gate 2>/dev/null || git checkout --quiet main
echo "HEAD: $(git log -1 --format='%h %s')"

cd engine || exit 1
echo "== cargo fmt --check =="
cargo fmt --all -- --check
echo "fmt rc=$?"

echo "== cargo test --workspace --all-targets --no-fail-fast =="
cargo test --workspace --all-targets --no-fail-fast 2>&1 | tail -40
