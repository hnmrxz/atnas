#!/usr/bin/env bash
set -u
export PATH="$HOME/.cargo/bin:$PATH"
cd "$HOME/atnas/engine" || exit 1

echo "== engine gate summary =="
cargo test --workspace --all-targets --no-fail-fast 2>&1 \
  | grep -E '^test result:' > /tmp/results.txt

echo "--- per-target ---"
cat /tmp/results.txt | nl -ba

echo "--- totals ---"
awk -F'[ ;]+' '
  /^test result:/ {
    for (i=1;i<=NF;i++) {
      if ($i=="passed")  p+=$(i-1);
      if ($i=="failed")  f+=$(i-1);
      if ($i=="ignored") g+=$(i-1);
    }
  }
  END { printf "passed=%d failed=%d ignored=%d targets=%d\n", p, f, g, NR }
' /tmp/results.txt
