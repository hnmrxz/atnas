---
name: Feature request
about: Propose a capability, with the trade-off stated
title: ''
labels: enhancement
---

## The problem this solves

Who runs into it, on which page or RPC, and what they do instead today.

## What you propose

Be concrete: the page or method, the data it needs, and what happens on the edge
cases you can already see.

## What it costs

Every feature is a maintenance and attack surface. Say what this adds to the
engine, the UI, the docs and the gates, and what you would cut to pay for it.

## Honesty checklist

- [ ] This does not lower an existing test gate, and it does not turn a failure into a skip.
- [ ] Any number I quote (RPC counts, sizes, timings) has a source: a run id, a
      command, or `atnas/evidence.json`.
- [ ] If hardware behaviour is involved, I ran it on hardware — or I said so if I did not.
