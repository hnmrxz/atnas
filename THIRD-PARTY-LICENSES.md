# Third-Party Licenses

NASty is licensed under GPL-3.0-only. This document lists the licenses of
third-party components used by NASty.

All dependencies use licenses compatible with GPL-3.0.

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

## Rust Engine Dependencies

| Crate | License |
|---|---|
| anyhow | MIT OR Apache-2.0 |
| argon2 | MIT OR Apache-2.0 |
| axum | MIT |
| base64 | MIT OR Apache-2.0 |
| futures-util | MIT OR Apache-2.0 |
| image | MIT OR Apache-2.0 |
| libc | MIT OR Apache-2.0 |
| portable-pty | MIT |
| rand | MIT OR Apache-2.0 |
| reqwest | MIT OR Apache-2.0 |
| rnix | MIT |
| rowan | MIT OR Apache-2.0 |
| rusqlite | MIT |
| schemars | MIT |
| serde | MIT OR Apache-2.0 |
| serde_json | MIT OR Apache-2.0 |
| sha2 | MIT OR Apache-2.0 |
| thiserror | MIT OR Apache-2.0 |
| tokio | MIT |
| tokio-util | MIT |
| tracing | MIT |
| tracing-subscriber | MIT |
| uuid | MIT OR Apache-2.0 |
| xattr | MIT OR Apache-2.0 |

## WebUI Dependencies

| Package | License |
|---|---|
| @internationalized/date | Apache-2.0 |
| @lucide/svelte | ISC |
| @novnc/novnc | MPL-2.0 |
| @mediabunny/ac3 | MPL-2.0; includes FFmpeg AC-3/E-AC-3 WASM codecs |
| @sveltejs/adapter-static | MIT |
| @sveltejs/kit | MIT |
| @sveltejs/vite-plugin-svelte | MIT |
| @tailwindcss/vite | MIT |
| @xterm/addon-fit | MIT |
| @xterm/addon-web-links | MIT |
| @xterm/xterm | MIT |
| bits-ui | MIT |
| clsx | MIT |
| layerchart | MIT |
| lightningcss | MPL-2.0 |
| mediabunny | MPL-2.0 |
| simple-icons | CC0-1.0 |
| svelte | MIT |
| svelte-check | MIT |
| tailwind-merge | MIT |
| tailwind-variants | MIT |
| tailwindcss | MIT |
| tw-animate-css | MIT |
| typescript | Apache-2.0 |
| vite | MIT |

## System Components (NixOS)

| Package | License |
|---|---|
| 7-Zip | LGPL-2.1-or-later; BSD-3-Clause |
| avahi | LGPL-2.1-or-later |
| bcachefs-tools | GPL-2.0 |
| btop | Apache-2.0 |
| caddy | Apache-2.0 |
| croc | MIT |
| docker | Apache-2.0 |
| ethtool | GPL-2.0 |
| fwupd | LGPL-2.1-or-later |
| hdparm | BSD-2-Clause |
| htop | GPL-2.0 |
| iperf3 | BSD-3-Clause |
| iotop-c | GPL-2.0 |
| iproute2 | GPL-2.0 |
| jq | MIT |
| lm-sensors | GPL-2.0 |
| lsof | Zlib |
| ncdu maintenance fork | MIT |
| nfs-utils | GPL-2.0 |
| nvme-cli | GPL-2.0 |
| openssh | BSD-2-Clause |
| OVMF | BSD-2-Clause |
| parted | GPL-3.0 |
| pciutils | GPL-2.0 |
| qemu | GPL-2.0 |
| rsync | GPL-3.0 |
| samba | GPL-3.0 |
| smartmontools | GPL-2.0 |
| SQLite | Public Domain |
| targetcli-fb | Apache-2.0 |
| tcpdump | BSD-3-Clause |
| util-linux | GPL-2.0 |
