# Visual baselines

Eleven PNGs produced by `atnas/scripts/smoke-visual.mjs` inside the hermetic stack
of the `Browser E2E` job. They are the reference pixels for app/settings/photos/users
(dark, 1440×900), apps/settings/photos (light) and four phone shots.

Rules that keep this gate meaningful:

- **Compare on the stack that produced them.** A baseline captured on a laptop has a
  different font stack; that is not a regression.
- **Freeze what moves.** Before each shot the harness sets `data-visual-freeze` on
  `<html>`; `src/app.css` hides `[data-visual-volatile]` (sidebar clock, version/kernel
  footer) and `.notice[data-shell-notice]` from the capture. The app still shows them
  to users. Anything else that renders host state must be marked before it enters a
  shot, or the gate fails on runs that changed no code (CI-STATUS §6.5 has the two
  run ids that taught this).
- **Bootstrap is explicit.** With no PNGs here the script writes candidates to
  `artifacts/visual/blob`, says so in the step summary, and exits 0. Committing those
  PNGs — naming the run that produced them — is what turns the gate strict again.
- **A diff means look.** The artifact keeps `visual/diff/*.png`; a real layout change
  re-baselines in a reviewed PR, a host-state leak gets marked volatile instead.

This file also keeps the directory tracked between a deliberate baseline deletion and
the commit that installs the regenerated PNGs.
