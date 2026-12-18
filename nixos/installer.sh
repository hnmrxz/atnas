#!/usr/bin/env bash

set -euo pipefail

# Environment contract. The canonical names are ATNAS_*. The root flake's
# installer wrapper (`nix run .#installer`) and .github/workflows/ci.yml still
# export the pre-rebrand ATNAS_* names and are outside this change, so both
# spellings are accepted; ATNAS_* wins when both are set.
ATNAS_INSTALL_SYSTEM=${ATNAS_INSTALL_SYSTEM:-${ATNAS_INSTALL_SYSTEM:-}}
ATNAS_INSTALL_BOOT_HELPER=${ATNAS_INSTALL_BOOT_HELPER:-${ATNAS_INSTALL_BOOT_HELPER:-}}
ATNAS_SYSTEM_FLAKE=${ATNAS_SYSTEM_FLAKE:-${ATNAS_SYSTEM_FLAKE:-}}
ATNAS_INSTALL_ALLOW_LOOP=${ATNAS_INSTALL_ALLOW_LOOP:-${ATNAS_INSTALL_ALLOW_LOOP:-}}
ATNAS_INSTALL_FLAKE_URL=${ATNAS_INSTALL_FLAKE_URL:-${ATNAS_INSTALL_ATNAS_FLAKE_URL:-}}

TARGET_ROOT=/mnt
DISK=""
PART_MODE=""
BOOT_MODE_REQUESTED=auto
ASSUME_YES=0
DRY_RUN=0
NO_REBOOT=0
STAGE_DIR=""
ROOT_MOUNTED=0
BOOT_MOUNTED=0

usage() {
  cat <<'EOF'
Usage: atnas-install [options]

Install ATNAS from a Linux live environment.

Options:
  --disk PATH       Target whole disk, for example /dev/nvme0n1
  --mode MODE       "whole" or "split"
  --boot-mode MODE  "auto" (default), "uefi", or "bios"; on aarch64, "uefi"
                    also works from a non-UEFI live system (U-Boot)
  --yes             Skip the final destructive confirmation
  --dry-run         Validate the host, disk, release lock, and evaluation only
  --no-reboot       Return to the live shell after installation
  -h, --help        Show this help

The split layout creates a 50 GiB OS partition and leaves partition 3
unformatted for later use through the ATNAS WebUI.
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

cleanup() {
  set +e
  if [ "$BOOT_MOUNTED" -eq 1 ] && mountpoint -q "$TARGET_ROOT/boot"; then
    umount "$TARGET_ROOT/boot"
  fi
  if [ "$ROOT_MOUNTED" -eq 1 ] && mountpoint -q "$TARGET_ROOT"; then
    umount "$TARGET_ROOT"
  fi
  if [ -n "$STAGE_DIR" ] && [ -d "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR"
  fi
}

trap cleanup EXIT INT TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --disk)
      [ "$#" -ge 2 ] || die "--disk requires a path"
      DISK=$2
      shift 2
      ;;
    --mode)
      [ "$#" -ge 2 ] || die "--mode requires whole or split"
      PART_MODE=$2
      shift 2
      ;;
    --boot-mode)
      [ "$#" -ge 2 ] || die "--boot-mode requires auto, uefi, or bios"
      BOOT_MODE_REQUESTED=$2
      shift 2
      ;;
    --yes)
      ASSUME_YES=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --no-reboot)
      NO_REBOOT=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1"
      ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "atnas-install must be run as root"
mountpoint -q "$TARGET_ROOT" && die "$TARGET_ROOT is already a mount point"
mountpoint -q "$TARGET_ROOT/boot" && die "$TARGET_ROOT/boot is already a mount point"

case "$(uname -m)" in
  x86_64) LOCAL_SYSTEM=x86_64-linux ;;
  aarch64) LOCAL_SYSTEM=aarch64-linux ;;
  *) die "unsupported architecture: $(uname -m)" ;;
esac
[ "$LOCAL_SYSTEM" = "$ATNAS_INSTALL_SYSTEM" ] \
  || die "installer is for $ATNAS_INSTALL_SYSTEM, but this host is $LOCAL_SYSTEM"

: "${ATNAS_INSTALL_BOOT_HELPER:?installer boot helper is missing}"
# Never allow a caller-supplied test path to override real firmware detection
# during a destructive install.
# Never allow a caller-supplied test path to override real firmware detection
# during a destructive install. ATNAS_EFI_DIR is the canonical spelling, the
# pre-rebrand one is still exported by older callers.
[ "$DRY_RUN" -eq 1 ] || unset ATNAS_EFI_DIR ATNAS_EFI_DIR
# shellcheck source=nixos/installer-boot.sh
source "$ATNAS_INSTALL_BOOT_HELPER"
BOOT_MODE=$(atnas_select_boot_mode "$BOOT_MODE_REQUESTED" "$LOCAL_SYSTEM") \
  || die "cannot install in the requested firmware mode"

shopt -s nullglob
secure_boot_vars=(/sys/firmware/efi/efivars/SecureBoot-*)
if [ "${#secure_boot_vars[@]}" -gt 0 ]; then
  secure_boot=$(od -An -t u1 -j 4 -N 1 "${secure_boot_vars[0]}" | tr -d ' ')
  [ "$secure_boot" != 1 ] || die "disable Secure Boot for the initial installation"
fi
shopt -u nullglob

list_disks() {
  echo "Available writable whole disks:"
  while read -r path size type ro; do
    [ "$type" = disk ] || continue
    [ "$ro" = 0 ] || continue
    model=$(lsblk -dn -o MODEL "$path" | xargs)
    serial=$(lsblk -dn -o SERIAL "$path" | xargs)
    printf '  %-20s %-8s  %s%s\n' \
      "$path" "$size" "${model:-unknown model}" "${serial:+ [$serial]}"
  done < <(lsblk -bdpno NAME,SIZE,TYPE,RO | numfmt --field=2 --to=iec-i --suffix=B)
}

echo "=== ATNAS live-system installer ==="
echo "Boot mode: $BOOT_MODE (detected from the live environment)"
if [ "$BOOT_MODE" = bios ]; then
  echo "Legacy BIOS uses GRUB and a GPT BIOS-boot partition; UEFI Secure Boot is unavailable."
else
  echo "UEFI uses systemd-boot and a FAT32 EFI partition."
fi
echo
list_disks
echo

if [ -z "$DISK" ]; then
  read -r -p "Target whole disk (for example /dev/nvme0n1): " DISK
fi

[ -b "$DISK" ] || die "$DISK is not a block device"
DISK=$(readlink -f "$DISK")
DISK_TYPE=$(lsblk -dn -o TYPE "$DISK")
if [ "$DISK_TYPE" != disk ]; then
  [ "${ATNAS_INSTALL_ALLOW_LOOP:-0}" = 1 ] && [ "$DISK_TYPE" = loop ] \
    || die "$DISK is not a whole disk"
fi
[ "$(lsblk -dn -o RO "$DISK")" = 0 ] || die "$DISK is read-only"

DISK_SIZE_B=$(lsblk -bdn -o SIZE "$DISK")
DISK_SIZE_G=$((DISK_SIZE_B / 1073741824))

mounted=$(lsblk --json -p -o MOUNTPOINTS "$DISK" \
  | jq -r '[.. | objects | .mountpoints? // empty | .[]? | select(. != null)] | length')
[ "$mounted" = 0 ] || die "$DISK or one of its partitions is mounted or active swap"

unsupported_children=$(lsblk -nrpo TYPE "$DISK" \
  | awk 'NR > 1 && $1 != "part" { print; found=1 } END { exit found ? 0 : 1 }' || true)
[ -z "$unsupported_children" ] \
  || die "$DISK has active stacked devices: $(echo "$unsupported_children" | tr '\n' ' ')"

if [ -z "$PART_MODE" ]; then
  echo "Partitioning mode:"
  echo "  1) whole - use the disk for the OS; use separate data disks"
  echo "  2) split - 50 GiB OS; leave the remainder unformatted"
  read -r -p "Choose [1/2]: " choice
  case "$choice" in
    1) PART_MODE="whole" ;;
    2) PART_MODE="split" ;;
    *) die "invalid partitioning mode" ;;
  esac
fi

case "$PART_MODE" in
  whole)
    [ "$DISK_SIZE_B" -ge 17179869184 ] \
      || die "whole-disk installation requires at least 16 GiB"
    ;;
  split)
    [ "$DISK_SIZE_B" -ge 55834574848 ] \
      || die "split installation requires at least 52 GiB"
    if [ "$DISK_SIZE_G" -lt 70 ]; then
      echo "Warning: only about $((DISK_SIZE_G - 50)) GiB will remain for data."
    fi
    ;;
  *) die "--mode must be whole or split" ;;
esac

DISK_IDENTITY=$(lsblk --json -b -d -o PATH,TYPE,SIZE,RO,SERIAL,WWN "$DISK" \
  | jq -c '.blockdevices[0] | {path,type,size,ro,serial,wwn}')

echo
echo "Selected disk:"
lsblk -d -o NAME,SIZE,MODEL,SERIAL,WWN,TRAN "$DISK"
echo "Boot mode: $BOOT_MODE"
if [ "$BOOT_MODE" = bios ]; then
  echo "Partition layout: 2 MiB BIOS-boot, ext4 root, optional unformatted data."
else
  echo "Partition layout: 511 MiB EFI, ext4 root, optional unformatted data."
fi
echo
echo "Existing signatures:"
wipefs "$DISK" || true
while read -r child; do
  wipefs "$child" || true
done < <(lsblk -nrpo NAME,TYPE "$DISK" | awk '$2 == "part" { print $1 }')

echo
echo "==> Resolving and evaluating the ATNAS release before disk changes..."
STAGE_DIR=$(mktemp -d -t atnas-install.XXXXXX)
cp "$ATNAS_SYSTEM_FLAKE/networking.nix" "$STAGE_DIR/"
cp "$ATNAS_SYSTEM_FLAKE/flake.nix" "$STAGE_DIR/"

# Point the `atnas` input somewhere other than the published tag.
#
# The rendered wrapper pins `atnas.url = "github:hnmrxz/atnas/v<workspace
# version>"`. That is the right default for an operator installing a
# released build, but it means the dry run can only be exercised against a
# tag that exists — CI would be validating the last release instead of the
# commit under test, and fails outright ("No commit found for SHA: vX.Y.Z")
# on any commit whose tag has not been published yet.
#
# CI sets this to `path:$GITHUB_WORKSPACE` so the evaluation covers the
# code being merged. A real install must never set it: it points the
# system at an unpinned path.
if [ -n "${ATNAS_INSTALL_FLAKE_URL:-}" ]; then
  case "$ATNAS_INSTALL_FLAKE_URL" in
    *[!A-Za-z0-9._:/+@=~-]*) die "ATNAS_INSTALL_FLAKE_URL contains unsupported characters" ;;
  esac
  sed -i \
    "s|^\([[:space:]]*\)atnas\.url = \".*\";|\1atnas.url = \"${ATNAS_INSTALL_FLAKE_URL}\";|" \
    "$STAGE_DIR/flake.nix"
  grep -Fq "atnas.url = \"${ATNAS_INSTALL_FLAKE_URL}\";" "$STAGE_DIR/flake.nix" \
    || die "could not point the atnas input at ${ATNAS_INSTALL_FLAKE_URL}"
  echo "==> atnas input overridden to ${ATNAS_INSTALL_FLAKE_URL} (test hook)"
fi

# ── Preflight: does the pinned release contain the files this tree imports? ──
#
# The rendered system flake imports module files *by path* from the pinned
# release tag (`${atnas}/nixos/modules/...`). A rename in the tree that renders
# the flake therefore makes the installer unable to install the release it
# pins: the evaluation below dies with "path ... does not exist" buried in a
# nix stack trace, after the longest network step of the whole run. The brand
# migration is exactly that case (`atnas.nix` was renamed to `atnas.nix`, and
# the v0.1.4 tag still ships the old name).
#
# Resolving the input first turns that into one sentence naming the tag and the
# file. It is skipped when the input was overridden for a test run (CI points
# it at `path:$GITHUB_WORKSPACE`, where the paths obviously exist).
if [ -z "${ATNAS_INSTALL_FLAKE_URL:-}" ] && command -v nix >/dev/null 2>&1; then
  pinned_url=$(sed -n 's/^[[:space:]]*atnas\.url = "\(.*\)";/\1/p' "$STAGE_DIR/flake.nix" | head -1)
  case "$pinned_url" in
    ""|path:*) ;;
    *)
      pinned_store=$(nix --extra-experimental-features 'nix-command flakes' \
        flake prefetch --json "$pinned_url" 2>/dev/null | jq -r '.storePath // empty' || true)
      if [ -z "$pinned_store" ]; then
        echo "warning: could not resolve the pinned input $pinned_url; skipping the module preflight" >&2
      else
        # `${atnas}` here is the flake attribute name, not a shell variable.
        # shellcheck disable=SC2016
        pinned_paths=$(sed -n 's|.*${atnas}/\([^"]*\)".*|\1|p' "$STAGE_DIR/flake.nix")
        while read -r rel; do
          [ -n "$rel" ] || continue
          [ -e "$pinned_store/$rel" ] || die "the pinned release $pinned_url does not contain $rel.
  The system flake rendered from this tree imports it by path, so the installed
  system would fail to evaluate. Build the ISO from the release tag instead
  (\`git checkout $pinned_url\`), or bump the tree's version and tag it."
        done <<< "$pinned_paths"
        echo "==> pinned input $pinned_url contains every module this tree imports"
      fi
      ;;
  esac
fi

atnas_write_boot_module "$STAGE_DIR/atnas-installer-boot.nix" "$BOOT_MODE" "$DISK" \
  || die "could not configure the bootloader"
cat > "$STAGE_DIR/hardware-configuration.nix" <<'EOF'
# Evaluation-only placeholder. The installer replaces this after partitioning.
{ ... }:
{
  fileSystems."/" = {
    device = "/dev/disk/by-label/ATNAS_ROOT";
    fsType = "ext4";
  };
EOF
if [ "$BOOT_MODE" = uefi ]; then
  # The evaluation stub must match the filesystem layout that will be
  # generated after partitioning; BIOS uses /boot on the ext4 root.
  cat >> "$STAGE_DIR/hardware-configuration.nix" <<'EOF'
  fileSystems."/boot" = {
    device = "/dev/disk/by-label/ATNAS_EFI";
    fsType = "vfat";
  };
EOF
fi
printf '}\n' >> "$STAGE_DIR/hardware-configuration.nix"
nix --extra-experimental-features 'nix-command flakes' flake lock "$STAGE_DIR"
nix --extra-experimental-features 'nix-command flakes' eval --raw \
  "$STAGE_DIR#nixosConfigurations.atnas.config.system.build.toplevel.drvPath" >/dev/null

if [ "$DRY_RUN" -eq 1 ]; then
  echo "Dry run passed. No disk changes were made."
  exit 0
fi

if [ "$ASSUME_YES" -ne 1 ]; then
  echo
  echo "WARNING: this will permanently erase $DISK."
  read -r -p "Type ERASE $DISK to continue: " confirmation
  [ "$confirmation" = "ERASE $DISK" ] || die "confirmation did not match"
fi

CURRENT_IDENTITY=$(lsblk --json -b -d -o PATH,TYPE,SIZE,RO,SERIAL,WWN "$DISK" \
  | jq -c '.blockdevices[0] | {path,type,size,ro,serial,wwn}')
[ "$CURRENT_IDENTITY" = "$DISK_IDENTITY" ] || die "disk identity changed before erase"

echo "==> Erasing old partition and filesystem signatures..."
while read -r child; do
  wipefs --all --force "$child"
done < <(lsblk -nrpo NAME,TYPE "$DISK" | awk '$2 == "part" { print $1 }')
wipefs --all --force "$DISK"
sgdisk --zap-all "$DISK"

echo "==> Partitioning $DISK..."
atnas_partition_disk "$DISK" "$BOOT_MODE" "$PART_MODE"

partprobe "$DISK" 2>/dev/null || true
udevadm settle --timeout=10

partition_path() {
  local part_number=$1
  local path=""
  local attempt
  for ((attempt = 1; attempt <= 20; attempt++)); do
    path=$(lsblk -nrpo NAME,PARTN "$DISK" \
      | awk -v part="$part_number" '$2 == part { print $1; exit }')
    if [ -n "$path" ] && [ -b "$path" ]; then
      printf '%s\n' "$path"
      return 0
    fi
    sleep 1
  done
  return 1
}

PART1=$(partition_path 1) || die "boot partition did not appear"
PART2=$(partition_path 2) || die "root partition did not appear"

echo "==> Formatting filesystem partitions..."
if [ "$BOOT_MODE" = uefi ]; then
  mkfs.fat -F32 -n ATNAS_EFI "$PART1"
fi
mkfs.ext4 -F -m 1 -L ATNAS_ROOT "$PART2"

echo "==> Mounting target filesystems..."
mkdir -p "$TARGET_ROOT"
mountpoint -q "$TARGET_ROOT" && die "$TARGET_ROOT is already a mount point"
mount -t ext4 "$PART2" "$TARGET_ROOT"
ROOT_MOUNTED=1
mkdir -p "$TARGET_ROOT/boot"
if [ "$BOOT_MODE" = uefi ]; then
  mount -t vfat "$PART1" "$TARGET_ROOT/boot"
  BOOT_MOUNTED=1
fi

echo "==> Installing the machine-local system wrapper..."
mkdir -p "$TARGET_ROOT/etc/nixos"
cp -a "$STAGE_DIR/." "$TARGET_ROOT/etc/nixos/"

echo "==> Generating hardware configuration..."
HW_DIR=$(mktemp -d -t atnas-hardware.XXXXXX)
nixos-generate-config --root "$TARGET_ROOT" --dir "$HW_DIR"
awk '
  /fileSystems\."\/fs\// { skip=1; depth=0 }
  skip {
    for (i=1; i<=length($0); i++) {
      c = substr($0, i, 1)
      if (c == "{") depth++
      if (c == "}") { depth--; if (depth <= 0) { skip=0; break } }
    }
    next
  }
  !skip
' "$HW_DIR/hardware-configuration.nix" \
  > "$TARGET_ROOT/etc/nixos/hardware-configuration.nix"
rm -rf "$HW_DIR"

# A loop target needs a profile the boot loader can actually honour.
#
# `nixos-generate-config` reads the mount source, sees a loop device, and records
# the *backing file* as the root device with `options = [ "loop" ]`. That config
# boots on the machine that holds the image and nowhere else: presented to a VM
# as a plain disk, the initrd has no /root/atnas-disk0.img and the boot dies with
# "Failed to mount /sysroot". The disk's content is identical, so address it the
# way the installed GRUB and the partition label already do.
if [ "${ATNAS_INSTALL_ALLOW_LOOP:-0}" = 1 ]; then
  cat > "$TARGET_ROOT/etc/nixos/hardware-configuration.nix" <<'EOF'
# Written by the ATNAS installer for a loop-device target.
#
# `nixos-generate-config` records the image *file* as the root device for a loop
# mount (`device = "/path/to/image"; options = [ "loop" ]`), which only boots on
# the host that holds that file. The installed system is booted as a plain disk,
# so the root is addressed by the label the installer already writes.
{ lib, ... }:
{
  boot.initrd.availableKernelModules = [ "virtio_pci" "virtio_blk" "sd_mod" "ext4" ];
  boot.kernelModules = [ ];
  fileSystems."/" = {
    device = "/dev/disk/by-label/ATNAS_ROOT";
    fsType = "ext4";
  };
  swapDevices = [ ];
  nixpkgs.hostPlatform = lib.mkDefault "x86_64-linux";
}
EOF
  echo "==> Loop target: hardware profile addresses / by label, not by image path"
fi

cat > "$TARGET_ROOT/etc/nixos/networking.nix" <<'EOF'
# Managed by ATNAS - edit via WebUI Settings > Network
{ ... }:
{
  networking.useDHCP = true;
}
EOF

mkdir -p "$TARGET_ROOT/var/lib/atnas"
cat > "$TARGET_ROOT/var/lib/atnas/networking.json" <<'EOF'
{ "interfaces": [], "dns": [], "bonds": [], "vlans": [] }
EOF

ATNAS_REF=$(jq -r '.nodes["atnas"].original.ref // empty' \
  "$TARGET_ROOT/etc/nixos/flake.lock")
ATNAS_REV=$(jq -r '.nodes["atnas"].locked.rev // empty' \
  "$TARGET_ROOT/etc/nixos/flake.lock")
case "$ATNAS_REF" in
  v*|s*) printf '%s\n' "$ATNAS_REF" > "$TARGET_ROOT/var/lib/atnas/version" ;;
  *) [ -z "$ATNAS_REV" ] || printf '%s\n' "${ATNAS_REV:0:7}" > "$TARGET_ROOT/var/lib/atnas/version" ;;
esac

echo "==> Installing ATNAS..."
# nixos-install's boot loader step (and the passwd prompt below) run commands such
# as `mount` inside the new system through `nixos-enter -c`, which keeps this
# script's PATH. That PATH names the installer's own /nix/store paths, and they
# exist in the target only when installer and release share a nixpkgs. Installing
# a release with an installer built from a newer nixpkgs originally failed after
# the whole system was built ("mount: command not found"), leaving the disk
# without a boot loader. The target's own tools are always at
# /run/current-system/sw/bin inside the chroot; on a non-NixOS host that directory
# does not exist, so appending it is safe either way.
#
# Ported from upstream atnas-project/atnas 1d2bd536 ("installer: let nixos-enter
# find the target's tools"); see atnas/UPSTREAM.md.
export PATH="$PATH:/run/current-system/sw/bin"
nixos-install --root "$TARGET_ROOT" \
  --flake "$TARGET_ROOT/etc/nixos#atnas" \
  --no-root-passwd

echo
echo "Installation complete. Default WebUI login: admin / admin"
echo "Installed boot mode: $BOOT_MODE"
if [ "$PART_MODE" = split ]; then
  PART3=$(partition_path 3) || die "data partition did not appear"
  echo "Unformatted data partition: $PART3"
fi

if [ -t 0 ]; then
  read -r -p "Set a root password now? [y/N]: " set_password
  if [[ "$set_password" =~ ^[Yy]$ ]]; then
    nixos-enter --root "$TARGET_ROOT" -c passwd
  fi
fi

cleanup
trap - EXIT INT TERM

if [ "$NO_REBOOT" -eq 1 ]; then
  echo "Target filesystems unmounted. Remove the live medium before rebooting."
else
  echo "Remove the live medium when the machine restarts."
  reboot
fi
