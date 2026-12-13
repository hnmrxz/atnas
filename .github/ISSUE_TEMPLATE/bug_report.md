---
name: Bug report
about: Something is broken on a real box or in the gates
title: ''
labels: bug
---

## What happened, and what you expected

## How to reproduce

1.
2.
3.

## Version and environment

- ATNAS version (from `/update` or `atnas --version`):
- Installation: real appliance / VM / developer checkout
- Browser and OS (for WebUI bugs):
- Filesystem state (for storage bugs): which pool, mounted or not, single disk or multi-device

## Evidence

Paste the relevant lines, not a screenshot of text:

- engine log (`journalctl -u atnas-engine` on the appliance, or the gate's `artifacts/engine.log`)
- the failing gate's output, and the run id if it is a CI failure
- for WebUI: the browser console errors and the route

## Which gates were run

- [ ] `cargo test --workspace --all-targets`
- [ ] `cd webui && npm run check && npx vitest run`
- [ ] the browser gates (`browser-e2e.yml` job, or locally per `atnas/CI-STATUS.md`)
- [ ] none — reporting from a device
