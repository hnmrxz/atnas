# Third-Party Licenses

ATNAS is licensed under GPL-3.0-only. This document lists the licenses of the
third-party components it uses.

All dependencies use licenses compatible with GPL-3.0-only. The lists below are
the **direct** dependencies, read out of the workspace manifests
(`engine/*/Cargo.toml`, `webui/package.json`) and their resolved packages, not
transcribed by hand. Transitive crates and npm packages are covered by the same
allow-list enforced in CI (`cargo deny check licenses`, `npm audit`).

## Evaluated and deliberately not used (image decoders)

The Photos wall reads EXIF from JPEG, PNG (`eXIf` chunk), WebP (`EXIF` chunk)
and the HEIC/HEIF/AVIF `Exif` item, but it does **not decode** HEIC or AVIF.
The candidate decoders were checked and rejected, so that nobody re-adds one
without re-checking these terms:

| Candidate | License | Why it is not a dependency |
|---|---|---|
| `heic` 0.2.1 (Imazen) | AGPL-3.0-only OR LicenseRef-Imazen-Commercial | AGPL would force the whole engine and appliance to AGPL-3.0 instead of GPL-3.0-only; the alternative is a paid commercial license. `engine/deny.toml` allows neither, so `cargo deny check licenses` would fail. |
| `libheif-rs` 3.0.0 → `libheif-sys` 5.3.1 | MIT (the wrapper); libheif itself LGPL-3.0-or-later | Licenses are compatible, but it is a `-sys` crate: the engine would only build on hosts with libheif 1.23 headers plus pkg-config, and Ubuntu 24.04 (the CI runner) ships libheif 1.17.6. It also grows the appliance's native closure (libde265, x265, aom). |
| `image` feature `avif-native` | MIT OR Apache-2.0 | Needs libdav1d (C). Its `AvifDecoder::new` decodes the whole picture before `dimensions()` is available, so the header-first pixel-bomb guard in `thumbnail.rs` (`MAX_PIXELS` before any allocation) could not be applied to it. |

`image`'s `avif` feature was also tried: it is an *encoder* (`ravif`/`rav1e`)
and adds no decoding capability, so it is not enabled.

## Rust engine dependencies (45 direct)

| Crate | License |
|---|---|
| anyhow | MIT OR Apache-2.0 |
| argon2 | MIT OR Apache-2.0 |
| async_zip | MIT |
| axum | MIT |
| base64 | MIT OR Apache-2.0 |
| bcrypt | MIT |
| bollard | Apache-2.0 |
| chrono | MIT OR Apache-2.0 |
| cron | MIT OR Apache-2.0 |
| futures-util | MIT OR Apache-2.0 |
| hmac | MIT OR Apache-2.0 |
| http | MIT OR Apache-2.0 |
| image | MIT OR Apache-2.0 |
| include_dir | MIT |
| jiff | Unlicense OR MIT |
| lettre | MIT |
| libc | MIT OR Apache-2.0 |
| openidconnect | MIT |
| portable-pty | MIT |
| rand | MIT OR Apache-2.0 |
| regex | MIT OR Apache-2.0 |
| reqwest | MIT OR Apache-2.0 |
| rnix | MIT |
| rowan | MIT OR Apache-2.0 |
| rusqlite | MIT |
| rustic_backend | Apache-2.0 OR MIT |
| rustic_core | Apache-2.0 OR MIT |
| schemars | MIT |
| serde | MIT OR Apache-2.0 |
| serde-saphyr | MIT OR Apache-2.0 |
| serde_json | MIT OR Apache-2.0 |
| sha2 | MIT OR Apache-2.0 |
| subtle | BSD-3-Clause |
| tempfile | MIT OR Apache-2.0 |
| thiserror | MIT OR Apache-2.0 |
| tokio | MIT |
| tokio-util | MIT |
| tracing | MIT |
| tracing-subscriber | MIT |
| url | MIT OR Apache-2.0 |
| uuid | Apache-2.0 OR MIT |
| webauthn-rs | MPL-2.0 |
| x509-parser | MIT OR Apache-2.0 |
| xattr | MIT OR Apache-2.0 |
| zbus | MIT |

`webauthn-rs` is the only MPL-2.0 crate in the engine; MPL-2.0 is
file-level copyleft, so it does not affect the license of ATNAS as a whole.

## WebUI dependencies (34 direct)

| Package | License |
|---|---|
| @codemirror/lang-json | MIT |
| @codemirror/lang-yaml | MIT |
| @codemirror/lint | MIT |
| @codemirror/state | MIT |
| @codemirror/theme-one-dark | MIT |
| @codemirror/view | MIT |
| @internationalized/date | Apache-2.0 |
| @lucide/svelte | ISC |
| @mediabunny/ac3 | MPL-2.0 |
| @novnc/novnc | MPL-2.0 |
| @simplewebauthn/browser | MIT |
| @sveltejs/adapter-static | MIT |
| @sveltejs/kit | MIT |
| @sveltejs/vite-plugin-svelte | MIT |
| @tailwindcss/vite | MIT |
| @types/node | MIT |
| @xterm/addon-fit | MIT |
| @xterm/addon-web-links | MIT |
| @xterm/xterm | MIT |
| bits-ui | MIT |
| clsx | MIT |
| codemirror | MIT |
| layerchart | MIT |
| mediabunny | MPL-2.0 |
| simple-icons | CC0-1.0 |
| svelte | MIT |
| svelte-check | MIT |
| tailwindcss | MIT |
| tailwind-merge | MIT |
| tailwind-variants | MIT |
| tw-animate-css | MIT |
| typescript | Apache-2.0 |
| vite | MIT |
| vitest | MIT |

`@mediabunny/ac3` bundles FFmpeg AC-3/E-AC-3 WASM codecs under MPL-2.0.
`lightningcss` (MPL-2.0) is pulled in transitively by Tailwind/Vite and is
compiled into the WebUI build output.

## System components (selected)

The appliance's package set is defined by `nixos/modules/nasty.nix` and the
service modules it imports; the installer image adds the boot chain and a
reduced firmware set. The authoritative license of every package is the
`meta.license` nixpkgs carries for it (evaluated through `flake.lock`); the
table below lists the components a user actually sees, for a first compliance
pass.

| Package | License |
|---|---|
| avahi | LGPL-2.1-or-later |
| bcachefs-tools | GPL-2.0 |
| btop | Apache-2.0 |
| caddy | Apache-2.0 |
| cloud-utils | GPL-3.0 |
| croc | MIT |
| dmidecode | GPL-2.0 |
| docker | Apache-2.0 |
| docker-compose | Apache-2.0 |
| ethtool | GPL-2.0 |
| fwupd | LGPL-2.1-or-later |
| gptfdisk | GPL-2.0 |
| hdparm | BSD-2-Clause |
| htop | GPL-2.0 |
| iotop-c | GPL-2.0 |
| iperf3 | BSD-3-Clause |
| iproute2 | GPL-2.0 |
| jq | MIT |
| keyutils | GPL-2.0 AND LGPL-2.1-or-later |
| lm-sensors | GPL-2.0 |
| lsof | Zlib |
| nano | GPL-3.0-or-later |
| ncdu (maintained fork) | MIT |
| nfs-utils | GPL-2.0 |
| nvme-cli | GPL-2.0 |
| openssh | BSD-2-Clause |
| openssl | Apache-2.0 |
| OVMF | BSD-2-Clause |
| parted | GPL-3.0-or-later |
| pciutils | GPL-2.0 |
| python3 | PSF-2.0 |
| qemu | GPL-2.0-or-later |
| restic-rest-server | BSD-2-Clause |
| rsync | GPL-3.0-or-later |
| rustic | MIT OR Apache-2.0 |
| samba | GPL-3.0-or-later |
| sbctl | MIT |
| smartmontools | GPL-2.0 |
| SQLite | Public Domain |
| strace | LGPL-2.1-or-later |
| targetcli-fb | Apache-2.0 |
| tcpdump | BSD-3-Clause |
| tmux | ISC |
| tpm2-tools | BSD-3-Clause |
| tree | GPL-2.0 |
| util-linux | GPL-2.0 |
| usbutils | GPL-2.0 |
| 7-Zip (`_7zz`) | LGPL-2.1-or-later; BSD-3-Clause |
