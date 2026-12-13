## What this changes

One paragraph: the behaviour before, the behaviour after, and why it is better.

## Evidence

Every claim needs a source. Paste the commands you ran and their result:

```
cargo test --workspace --all-targets      →  N passed / 0 failed
cd webui && npm run check && npx vitest run →  N files / M tests passed
node atnas/scripts/check-docs.mjs          →  links / index / numbers / sha
```

If a gate could not be run, say which one and why — "not run" is acceptable,
"assumed green" is not.

## Honesty checklist

- [ ] No assertion was deleted, weakened, or converted to a skip.
- [ ] Any number in the docs matches `atnas/evidence.json`, and the ledger was
      refreshed if a number moved.
- [ ] Anything measured on a VM says VM; anything that needs hardware says so.
- [ ] If this fixes a filed issue, it says `Fixes #N`.

## Test plan (what a reviewer should poke at)

- [ ] the page / RPC named above, on a real box if the change is about hardware
- [ ] the gate that would have caught the old behaviour, if one exists or was added
