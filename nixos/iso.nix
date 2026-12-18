{ config, pkgs, lib, atnas-engine, atnas-webui, atnas-version, nixpkgs, atnas-rootfs-toplevel ? null, installerSystemFlake, ... }:

let
  atnas-grub-theme = pkgs.runCommand "atnas-grub-theme" {
    nativeBuildInputs = [ pkgs.librsvg pkgs.imagemagick ];
  } ''
    nixos=${pkgs.nixos-grub2-theme}
    mkdir -p $out

    # Copy all theme chrome from nixos-grub2-theme (borders, fonts, icons, etc.)
    cp $nixos/*.png $nixos/*.pf2 $nixos/fonts.sh $out/
    cp -r $nixos/icons $out/
    # Files copied from the Nix store are read-only; make them writable so we
    # can overwrite background.png and logo.png with our own versions below.
    chmod -R u+w $out/

    # Replace background with a solid dark canvas (1920×1080).
    # PNG24: = 8-bit RGB — GRUB requires bit depth 8 or 16.
    magick -size 1920x1080 xc:'#0f1117' -type TrueColor -depth 8 PNG24:$out/background.png

    # Replace logo with the ATNAS logo (320×320, white SVG on transparent bg).
    # rsvg-convert outputs raw RGBA; re-encode as 16-bit RGBA (PNG64:) so GRUB
    # gets the full quality gradient/anti-aliasing instead of a lossy 8-bit palette.
    rsvg-convert -w 320 -h 320 \
      ${../webui/src/lib/assets/atnas-white.svg} \
      -o /tmp/atnas-logo-raw.png
    magick /tmp/atnas-logo-raw.png -type TrueColorAlpha -depth 16 PNG64:$out/logo.png

    # Rewrite theme.txt: bigger logo, dark transparent menu (no white box),
    # and better contrast item colors.
    cat > $out/theme.txt << 'EOF'
title-text: ""
title-font: "DejaVu Regular"
title-color: "#ffffff"

+ image {
  top = 4%
  height = 320
  width = 320
  left = 50%-160
  file = "logo.png"
}

desktop-image: "background.png"
message-font: "DejaVu Regular"
message-color: "#aaaaaa"
terminal-font: "Unifont Regular"
terminal-box: "terminal_*.png"

+ progress_bar {
  id = "__timeout__"
  top = 95%-32
  left  = 50%-25%
  height = 32
  width = 50%
  show_text = true
  text = "@TIMEOUT_NOTIFICATION_MIDDLE@"
  border_color = #5579C4
  bg_color = #1e2130
  fg_color = #5579C4
}

+ boot_menu {
  left = 50%-300
  width = 600
  top = 4%+320+4%
  height = 100%-4%-320-4%-4%-32-4%
  item_font = "DejaVu Regular"
  item_color = "#9aa0b4"
  item_height = 44
  item_icon_space = 14
  item_spacing = 4
  item_padding = 8
  selected_item_font = "DejaVu Regular"
  selected_item_color = "#ffffff"
  selected_item_pixmap_style = "select_*.png"
  icon_height = 32
  icon_width = 42
  scrollbar = false
}
EOF
  '';
  # ── Installer firmware set ────────────────────────────────────────────
  # The upstream installer profile turns on `hardware.enableAllHardware`,
  # which pulls in the whole linux-firmware tree: 835 MB on disk and 823 MB
  # inside this squashfs, because it is already-compressed binary blobs that
  # no compressor can shrink. Almost all of it is for hardware an *installer*
  # cannot use:
  #
  #   qcom 207 MB (mobile SoCs), nvidia 106 + amdgpu 29 + i915 10 + xe 4 +
  #   radeon 2 (GPUs — the console runs on simpledrm), iwlwifi 98 + ath10k/
  #   ath11k/ath12k 50 + mediatek 38 + rtw89 7 (Wi-Fi and Bluetooth;
  #   `networking.wireless.enable` is forced off on this medium anyway, so the
  #   live environment cannot use Wi-Fi at all), ipu/ish/vsc/vpu (cameras),
  #   audio DSPs, TV tuners, USB gadget toys.
  #
  # What stays is what an install actually needs to come up: wired NICs and
  # disk controllers. Measured with mksquashfs at the exact settings used for
  # this image: full tree 823 MB -> kept set 139 MB, i.e. -684 MB.
  installerFirmwareKeep = [
    "rtl_nic" # Realtek RTL8168/8111/8125 — ubiquitous on consumer NAS boards
    "bnx2"
    "bnx2x"
    "brcm" # Broadcom NetXtreme / bnx
    "qed" # QLogic FastLinQ 4xxxx
    "cxgb4" # Chelsio T4/T5/T6
    "netronome" # Netronome/Corigine Agilio
    "mellanox" # ConnectX 10/25/40/100G (ConnectX-3 loads fw from the host)
    "liquidio"
    "cavium"
    "nxp"
    "dpaa2"
    "tigon"
    "vxge"
    "tehuti"
    "3com"
    "acenic"
    "myricom"
    "aic" # Adaptec/PMC aic94xx SAS
    "isci" # Intel C600 SAS
    "intel" # pruned to intel/ice (E810) below
  ];
  installerFirmware = pkgs.runCommand "atnas-installer-firmware" { } ''
    mkdir -p "$out/lib"
    cp -a ${pkgs.linux-firmware}/lib/firmware "$out/lib/firmware"
    chmod -R u+w "$out/lib/firmware"
    cd "$out/lib/firmware"
    keep="${lib.concatStringsSep " " installerFirmwareKeep}"
    for entry in *; do
      case " $keep " in
        *" $entry "*) ;;
        *) rm -rf "$entry" ;;
      esac
    done
    # Everything under intel/ except the E810 (ice) DDP firmware is GPU,
    # camera (ipu), audio DSP or Bluetooth.
    for sub in intel/*; do
      case "$sub" in
        intel/ice) ;;
        *) rm -rf "$sub" ;;
      esac
    done
    # linux-firmware uses relative symlinks across directories (e.g.
    # brcm/brcmfmac*.bin -> ../cypress/cyfmac*.bin). Pruning above can leave
    # those dangling, and nixpkgs' firmware-compression wrapper walks the tree
    # and refuses to build with broken links. A link whose target is not on
    # the medium is dead weight either way.
    find . -xtype l -delete
  '';
in
{
  # Pre-built packages in the ISO's Nix store so nixos-install
  # can reuse them instead of recompiling from source.
  #
  # `nixpkgs` here was re-measured during the size work: removing this entry
  # saved exactly 0 bytes, because the flake's nixpkgs source stays in the
  # closure anyway through `nix.registry.nixpkgs` (/etc/nix/registry.json
  # points at it). Left in place; the actual image savings come from the
  # firmware set and documentation below.
  system.extraDependencies = [ nixpkgs atnas-engine ]
    ++ lib.optional (atnas-rootfs-toplevel != null) atnas-rootfs-toplevel
    ++ lib.optional (atnas-webui != null) atnas-webui;

  # Bundle the slim local system flake on the ISO. The installed appliance keeps
  # only a wrapper flake plus machine-local modules under /etc/nixos.
  environment.etc."atnas-system-flake".source = installerSystemFlake;
  # The installer only needs this template. Embedding the entire source tree
  # under /etc/atnas-source kept unrelated docs and assets in the ISO closure.
  environment.etc."atnas-system-flake-template".source = ./system-flake/flake.nix.template;

  # ── Branding ──────────────────────────────────────────────
  image.baseName = lib.mkForce "atnas";
  # The volume label is what `file` prints, what the desktop shows for the
  # mounted USB stick, and what stage-1 matches to find the medium. It used to
  # be the pre-rebrand ATNAS_INSTALLER, i.e. the old name on the most visible surface of
  # the product.
  isoImage.volumeID = "ATNAS_INSTALLER";
  # `distroName` already supplies the "ATNAS " prefix and
  # `system.nixos.label` below supplies the version, so this suffix
  # only needs to add the "Installer" disambiguator — keeping
  # "ATNAS" in here too would produce the awkward `ATNAS v0.0.8
  # ATNAS Installer` we shipped pre-cleanup.
  isoImage.appendToMenuLabel = " Installer";

  # These two drive every user-visible release string: the GRUB/isolinux menu
  # label ("${distroName} ${label} Installer"), /etc/os-release NAME and
  # PRETTY_NAME, and (via distroId) DEFAULT_HOSTNAME.
  system.nixos.distroName = "ATNAS";
  system.nixos.distroId = "atnas";
  # Override the default release.commit-date.commit-hash label
  # (e.g. "26.05.20260515.d233902") with the ATNAS version. Surfaces
  # as the middle token in the boot menu — `ATNAS v0.0.8
  # Installer` reads cleaner than the nixpkgs commit blob.
  system.nixos.label = "v${atnas-version}";

  boot.supportedFilesystems = [ "bcachefs" ];

  # ── Size of the medium ────────────────────────────────────────────────
  # Everything below is what keeps this image comfortably under GitHub's
  # 2 GiB per-asset limit (2147483648 bytes) instead of straddling it, with
  # the measured saving of each change at the settings used here.
  #
  # 1. Firmware: the full tree the upstream installer profile enables is
  #    823 MB of the squashfs; the installer set built above is 139 MB.
  #    Measured saving: -684 MB. The other redistributable firmware packages
  #    that flag brings in (sof/alsa/DVB/Realtek-wifi blobs) add another
  #    measured -25 MB. (See installerFirmware.)
  hardware.enableRedistributableFirmware = lib.mkForce false;
  hardware.firmware = [ installerFirmware ];
  #
  # 2. Documentation: the minimal-CD profile forces man pages and the NixOS
  #    manual back on with `mkImageMediaOverride`. This medium boots straight
  #    into a guided installer and the project docs live on GitHub; measured
  #    saving -5 MB (nixos-manual-html plus the per-package `-man` outputs).
  #    The packages' `-doc` outputs stay: they are referenced from the
  #    appliance closure, not from this option.
  documentation.enable = lib.mkForce false;
  documentation.doc.enable = lib.mkForce false;
  documentation.info.enable = lib.mkForce false;
  documentation.man.enable = lib.mkForce false;
  documentation.nixos.enable = lib.mkForce false;
  #
  # 3. Compression was already tightened below (xz + BCJ + 100% dict), and
  #    the largest remaining items are the pre-built appliance closure
  #    (qemu ~964 MB, docker, samba, python) that nixos-install reuses and the
  #    kernel modules — both deliberately kept. Dropping the pre-baked
  #    appliance would save more but would turn every install into a ~2 GB
  #    download from the binary cache, so the medium stays self-sufficient.

  # Support both UEFI and legacy BIOS boot
  isoImage.makeEfiBootable = true;
  isoImage.makeUsbBootable = true;
  isoImage.grubTheme = atnas-grub-theme;

  # Compress the squashfs with xz instead of the nixpkgs default
  # (`zstd -Xcompression-level 19`). The store closure grew past ~2 GiB
  # at v0.0.12 and the resulting .iso crossed GitHub's hard 2 GiB
  # per-release-asset limit, so `gh release upload` 422'd ("size must be
  # less than 2147483648"). xz buys ~8-12% over zstd-19 on a Nix store
  # image — well over 100 MB of headroom — at the cost of a slightly
  # slower installer live-boot. The *installed* appliance runs from
  # bcachefs, not this squashfs, so runtime performance is unaffected.
  # BCJ filters improve compression of architecture-specific machine code.
  isoImage.squashfsCompression = lib.mkForce (
    "xz -Xdict-size 100%"
    + lib.optionalString pkgs.stdenv.hostPlatform.isx86_64 " -Xbcj x86"
    + lib.optionalString pkgs.stdenv.hostPlatform.isAarch64 " -Xbcj arm64"
  );

  # The live initrd sits outside the compressed SquashFS. Use xz here too;
  # the installed appliance is built from a separate configuration.
  boot.initrd.compressor = "xz";
  boot.initrd.compressorArgs = [ "--check=crc32" "--threads=1" "--lzma2=preset=9e,dict=16MiB" ];

  environment.systemPackages = with pkgs; [
    bcachefs-tools
    parted
    gptfdisk
    nvme-cli
    util-linux
    e2fsprogs
    dosfstools
    nixos-install-tools

    (writeShellScriptBin "atnas-install" ''
      set -euo pipefail

      if [ "$(id -u)" -ne 0 ]; then
        echo "Error: atnas-install must be run as root"
        exit 1
      fi

      unset ATNAS_EFI_DIR ATNAS_EFI_DIR
      source ${./installer-boot.sh}
      case "$(uname -m)" in
        x86_64) INSTALL_SYSTEM=x86_64-linux ;;
        aarch64) INSTALL_SYSTEM=aarch64-linux ;;
        *) echo "Error: unsupported CPU architecture" >&2; exit 1 ;;
      esac
      BOOT_MODE=$(atnas_select_boot_mode auto "$INSTALL_SYSTEM") || exit 1

      echo "=== ATNAS Guided Installer ==="
      echo "Boot mode: $BOOT_MODE (detected from the live environment)"
      if [ "$BOOT_MODE" = bios ]; then
        echo "Legacy BIOS uses GRUB and a GPT BIOS-boot partition; UEFI Secure Boot is unavailable."
      else
        echo "UEFI uses systemd-boot and a FAT32 EFI partition."
      fi
      echo ""

      # List available disks
      echo "Available disks:"
      lsblk -d -o NAME,SIZE,MODEL | grep -v loop
      echo ""

      read -p "Enter disk to install to (e.g., sda): " DISK
      DISK="/dev/$DISK"

      if [ ! -b "$DISK" ]; then
        echo "Error: $DISK is not a block device"
        exit 1
      fi
      DISK=$(readlink -f "$DISK")

      # Get disk size in GiB for display
      DISK_SIZE_B=$(lsblk -b -d -n -o SIZE "$DISK")
      DISK_SIZE_G=$(( DISK_SIZE_B / 1073741824 ))
      DISK_IDENTITY=$(lsblk --json -b -d -o PATH,TYPE,SIZE,RO,SERIAL,WWN "$DISK" \
        | ${pkgs.jq}/bin/jq -c '.blockdevices[0] | {path,type,size,ro,serial,wwn}')
      BOOT_MODULE_TMP=$(mktemp /tmp/atnas-boot-mode.XXXXXX)
      trap 'rm -f "$BOOT_MODULE_TMP"' EXIT
      atnas_write_boot_module "$BOOT_MODULE_TMP" "$BOOT_MODE" "$DISK" || exit 1

      echo ""
      echo "Disk: $DISK (''${DISK_SIZE_G} GiB)"
      echo ""
      echo "Partitioning mode:"
      echo "  1) Use entire disk for ATNAS OS (recommended if you have separate data disks)"
      echo "  2) Split disk: 50 GiB for OS, rest for data (single-disk setup)"
      echo ""
      read -p "Choose [1/2]: " PART_MODE

      if [ "$PART_MODE" != "1" ] && [ "$PART_MODE" != "2" ]; then
        echo "Invalid choice."
        exit 1
      fi

      if [ "$PART_MODE" = "2" ] && [ "$DISK_SIZE_G" -lt 52 ]; then
        echo "Error: split mode requires a disk of at least 52 GiB."
        exit 1
      fi

      if [ "$PART_MODE" = "2" ] && [ "$DISK_SIZE_G" -lt 70 ]; then
        echo ""
        echo "WARNING: Disk is only ''${DISK_SIZE_G} GiB. After 50 GiB for the OS,"
        echo "only $(( DISK_SIZE_G - 50 )) GiB will remain for data."
        echo "Consider using mode 1 with a separate data disk instead."
        read -p "Continue anyway? (yes/no): " SMALL_CONFIRM
        if [ "$SMALL_CONFIRM" != "yes" ]; then
          echo "Aborted."
          exit 0
        fi
      fi


      # ── Network configuration ─────────────────────────────────────
      echo ""
      echo "Network Configuration:"
      echo "  1) DHCP  (automatic — recommended for most setups)"
      echo "  2) Static IP"
      echo ""
      read -p "Choose [1/2, default 1]: " NET_MODE
      NET_MODE=''${NET_MODE:-1}
      if [ "$NET_MODE" != "1" ] && [ "$NET_MODE" != "2" ]; then
        NET_MODE=1
      fi

      if [ "$NET_MODE" = "2" ]; then
        NET_IFACE=$(${pkgs.iproute2}/bin/ip -4 route get 1.1.1.1 2>/dev/null \
          | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}' \
          | head -1 || true)
        echo ""
        echo "  Detected interface: ''${NET_IFACE:-unknown}"
        echo ""
        read -p "  IP address    (e.g. 192.168.1.100): " NET_IP
        read -p "  Prefix length (e.g. 24 for /24):   " NET_PREFIX
        read -p "  Gateway       (e.g. 192.168.1.1):  " NET_GW
        read -p "  DNS servers, space-separated [1.1.1.1 8.8.8.8]: " NET_DNS
        NET_DNS=''${NET_DNS:-"1.1.1.1 8.8.8.8"}
        if [ -z "$NET_IP" ] || [ -z "$NET_PREFIX" ] || [ -z "$NET_GW" ]; then
          echo "Error: address, prefix length, and gateway are required for static IP."
          exit 1
        fi
      fi

      echo ""
      echo "Boot mode: $BOOT_MODE"
      if [ "$BOOT_MODE" = bios ]; then
        echo "Partition layout: 2 MiB BIOS-boot, ext4 root, optional unformatted data."
      else
        echo "Partition layout: 511 MiB EFI, ext4 root, optional unformatted data."
      fi
      echo "WARNING: This will ERASE all data on $DISK"
      read -p "Continue? (yes/no): " CONFIRM
      if [ "$CONFIRM" != "yes" ]; then
        echo "Aborted."
        exit 0
      fi

      # Determine partition suffix style
      CURRENT_IDENTITY=$(lsblk --json -b -d -o PATH,TYPE,SIZE,RO,SERIAL,WWN "$DISK" \
        | ${pkgs.jq}/bin/jq -c '.blockdevices[0] | {path,type,size,ro,serial,wwn}')
      if [ "$CURRENT_IDENTITY" != "$DISK_IDENTITY" ]; then
        echo "Error: disk identity changed before erase; nothing was written" >&2
        exit 1
      fi
      PSEP=""
      if [[ "$DISK" == *nvme* ]] || [[ "$DISK" == *mmcblk* ]]; then
        PSEP="p"
      fi

      echo ""
      echo "==> Partitioning $DISK..."
      if [ "$PART_MODE" = "1" ]; then LAYOUT=whole; else LAYOUT=split; fi
      atnas_partition_disk "$DISK" "$BOOT_MODE" "$LAYOUT"

      # Re-read partition table and wait for devices to settle
      partprobe "$DISK" 2>/dev/null || true
      udevadm settle --timeout=10
      sleep 1

      PART1="''${DISK}''${PSEP}1"
      PART2="''${DISK}''${PSEP}2"

      echo "==> Formatting partitions..."
      if [ "$BOOT_MODE" = uefi ]; then
        mkfs.fat -F32 "$PART1"
      fi
      mkfs.ext4 -F -m 1 "$PART2"
      sync

      if [ "$PART_MODE" = "2" ]; then
        PART3="''${DISK}''${PSEP}3"
        echo "==> Data partition: $PART3 (left unformatted for filesystem creation via WebUI)"
      fi

      echo "==> Mounting..."
      mount -t ext4 "$PART2" /mnt
      mkdir -p /mnt/boot
      if [ "$BOOT_MODE" = uefi ]; then
        mount -t vfat "$PART1" /mnt/boot
      fi

      echo "==> Bootstrapping local system flake..."
      mkdir -p /mnt/etc/nixos
      # No seed flake.lock — the explicit `nix flake lock` step at
      # the bottom of this script builds the entire transitive lock
      # graph from the rendered template's input declarations. See
      # flake.nix's installerSystemFlake comment for why.

      echo "==> Detecting local system identifier..."
      LOCAL_SYSTEM=$(nix --extra-experimental-features 'nix-command flakes' eval --impure --raw --expr builtins.currentSystem)
      if [ -z "$LOCAL_SYSTEM" ]; then
        echo "Error: failed to detect local system identifier"
        exit 1
      fi
      if [ ! -f /etc/atnas-system-flake-template ]; then
        echo "Error: missing /etc/atnas-system-flake-template"
        exit 1
      fi
      ${atnas-engine}/bin/atnas-engine bootstrap-system-flake \
        --dest-dir /mnt/etc/nixos \
        --template-file /etc/atnas-system-flake-template \
        --system "$LOCAL_SYSTEM" >/dev/null
      install -m 0644 "$BOOT_MODULE_TMP" /mnt/etc/nixos/atnas-installer-boot.nix

      echo "==> Generating hardware configuration..."
      nixos-generate-config --root /mnt --dir /tmp/hw-config

      # Strip any /fs/ mount entries from the generated config.
      # Filesystem mounts are managed at runtime by the engine; if left in
      # hardware-configuration.nix they will block boot after filesystem destruction.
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
      ' /tmp/hw-config/hardware-configuration.nix > /tmp/hw-clean.nix \
        && mv /tmp/hw-clean.nix /tmp/hw-config/hardware-configuration.nix

      # nixos-generate-config writes a 3-line header telling the user to edit
      # /etc/nixos/configuration.nix — a file the ATNAS appliance has no copy of
      # (the system config lives in the `atnas` flake input; local overrides
      # belong in /etc/nixos/custom.nix). Left as-is it sends
      # NixOS-literate operators chasing a missing file (issue #575). Replace it
      # with a header that describes the actual flake-based layout.
      if head -n1 /tmp/hw-config/hardware-configuration.nix | grep -q 'Do not modify this file'; then
        {
          printf '%s\n' \
            '# Auto-generated hardware detection for THIS machine (disks, kernel' \
            '# modules, CPU). Do not hand-edit — the ATNAS installer regenerates it.' \
            '#' \
            '# ATNAS is a flake-based appliance: there is NO /etc/nixos/configuration.nix,' \
            '# so NixOS guides that say "edit configuration.nix" do not map here.' \
            '#   * System config lives in the `atnas` flake input' \
            '#     (github:hnmrxz/atnas), imported by /etc/nixos/flake.nix.' \
            '#   * Network, TLS, shares, apps and the upstream ref are managed by the' \
            '#     ATNAS engine / WebUI — not by hand-editing .nix files.' \
            '#   * Put extra NixOS options, packages, and units in /etc/nixos/custom.nix.' \
            '#     ATNAS imports that file when present and never overwrites it.' \
            '#   * To track a different atnas/bcachefs ref, use the WebUI Upstream section.'
          tail -n +4 /tmp/hw-config/hardware-configuration.nix
        } > /tmp/hw-config/hardware-configuration.nix.atnas \
          && mv /tmp/hw-config/hardware-configuration.nix.atnas /tmp/hw-config/hardware-configuration.nix
      fi

      cp /tmp/hw-config/hardware-configuration.nix /mnt/etc/nixos/hardware-configuration.nix

      echo "==> Writing network configuration..."
      mkdir -p /mnt/var/lib/atnas
      if [ "$NET_MODE" = "2" ]; then
        NS_LIST=""
        for ns in $NET_DNS; do
          NS_LIST="$NS_LIST \"$ns\""
        done
        printf '%s\n' \
          '# Managed by ATNAS — edit via WebUI Settings > Network' \
          '{ ... }:' \
          '{' \
          '  networking.useDHCP = false;' \
          "  networking.interfaces.''${NET_IFACE}.ipv4.addresses = [{ address = \"''${NET_IP}\"; prefixLength = ''${NET_PREFIX}; }];" \
          "  networking.defaultGateway = \"''${NET_GW}\";" \
          "  networking.nameservers = [''${NS_LIST} ];" \
          '}' \
          > /mnt/etc/nixos/networking.nix
        # Write networking.json in new multi-interface format
        printf '%s\n' \
          '{' \
          '  "interfaces": [{' \
          "    \"name\": \"''${NET_IFACE}\"," \
          '    "enabled": true,' \
          '    "ipv4": {' \
          '      "method": "static",' \
          "      \"addresses\": [\"''${NET_IP}/''${NET_PREFIX}\"]," \
          "      \"gateway\": \"''${NET_GW}\"" \
          '    },' \
          '    "ipv6": { "method": "slaac", "addresses": [], "gateway": null },' \
          '    "mtu": null' \
          '  }],' \
          "  \"dns\": [$(echo "$NET_DNS" | sed 's/ /, /g; s/[^ ,][^ ,]*/\"&\"/g')]," \
          '  "bonds": [],' \
          '  "vlans": []' \
          '}' \
          > /mnt/var/lib/atnas/networking.json
      else
        printf '%s\n' \
          '# Managed by ATNAS — edit via WebUI Settings > Network' \
          '{ ... }:' \
          '{' \
          '  networking.useDHCP = true;' \
          '}' \
          > /mnt/etc/nixos/networking.nix
        # Write default DHCP networking.json
        printf '%s\n' \
          '{ "interfaces": [], "dns": [], "bonds": [], "vlans": [] }' \
          > /mnt/var/lib/atnas/networking.json
      fi

      # Settle the wrapper's flake.lock against the rendered
      # flake.nix BEFORE nixos-install starts evaluating. There's no
      # seed lock to start from (flake.nix bundles only flake.nix
      # itself, no flake.lock — see installerSystemFlake), so this
      # pass builds the whole transitive lock graph from upstream:
      # the atnas flake input + nixpkgs + bcachefs-tools. Network-bound; the install
      # already needs network for binary cache substitution.
      #
      # Without this explicit pass, nixos-install would do the same
      # lock work mid-evaluation, which invalidates the
      # `path:/mnt/etc/nixos` narHash that atnasSystemFlakeSnapshot
      # captures during eval and produces the cryptic NAR hash
      # mismatch errors that bit v0.0.9. PR #340 history walks
      # through three earlier attempts that tried to hand-construct
      # a complete bundled lock; each missed a different sub-case of
      # nix's lock-shape invariants. Letting nix build the lock at
      # install time eliminates the whole class.
      echo "==> Locking wrapper flake inputs..."
      # The generated wrapper keeps the legacy `atnas` input key internally so
      # existing engines/updaters can still resolve it (see flake.nix /
      # update.rs compatibility notes). The installer is operator-facing,
      # though: rewrite that internal key in nix's progress output so the
      # install screen shows ATNAS-branded input names only. pipefail is set
      # at the top of this script, so a failed lock still immediately fails
      # the install.
      nix --extra-experimental-features 'nix-command flakes' \
        flake lock /mnt/etc/nixos 2>&1 | sed 's/atnas/atnas/g'

      echo "==> Recording installed ATNAS version..."
      ATNAS_REF=$(jq -r '.nodes["atnas"].original.ref // empty' /mnt/etc/nixos/flake.lock 2>/dev/null || true)
      ATNAS_REV=$(jq -r '.nodes["atnas"].locked.rev // empty' /mnt/etc/nixos/flake.lock 2>/dev/null || true)
      case "$ATNAS_REF" in
        v*|s*) echo "$ATNAS_REF" > /mnt/var/lib/atnas/version ;;
        *) [ -n "$ATNAS_REV" ] && echo "''${ATNAS_REV:0:7}" > /mnt/var/lib/atnas/version || true ;;
      esac

      echo "==> Installing ATNAS..."
      echo "    (this may take a while on first install)"
      nixos-install --flake /mnt/etc/nixos#atnas --no-root-passwd 2>&1 | sed 's/atnas/atnas/g'

      # Detect IP address to show in post-install message
      ATNAS_IP=$(${pkgs.iproute2}/bin/ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K[^ ]+' || echo "<ip>")

      echo ""
      echo "=== Installation complete! ==="
      echo "  Installed boot mode: $BOOT_MODE"
      echo ""
      echo "  The ATNAS WebUI will be available at https://$ATNAS_IP/"
      echo "  Default login: admin / admin"
      echo ""
      if [ "$PART_MODE" = "2" ]; then
        echo "  Data partition: $PART3 (create a filesystem via WebUI)"
        echo ""
      fi
      echo "  To reconfigure later:"
      echo "    nixos-rebuild switch --flake /etc/nixos#atnas"
      echo ""

      read -p "Set root password now? (yes/no): " SET_PW
      if [ "$SET_PW" = "yes" ]; then
        nixos-enter --root /mnt -c 'passwd'
      fi

      echo ""
      read -p "Press Enter to reboot or Ctrl+C for a shell... "
      reboot
    '')
  ];

  # Enable networking for installation
  networking.wireless.enable = pkgs.lib.mkForce false;
  networking.useDHCP = pkgs.lib.mkForce true;

  # Auto-launch the installer on tty1
  services.getty.autologinUser = lib.mkForce "root";
  programs.bash.loginShellInit = ''
    # Auto-launch installer on tty1 (only once)
    if [ "$(tty)" = "/dev/tty1" ] && [ ! -f /tmp/.atnas-installer-ran ]; then
      touch /tmp/.atnas-installer-ran
      atnas-install
    fi
  '';

  # Installer welcome message (for other ttys)
  services.getty.helpLine = ''

    \e[1;34m ###  ##### #   #  ###   ####
    #   #   #   ##  # #   # #
    #   #   #   # # # #   #  ###
    #####   #   #  ## #####     #
    #   #   #   #   # #   # ####
    #   #   #   #   # #   #\e[0m
    ATNAS — Storage with attitude

    Run the guided installer:  atnas-install

    The installer supports two modes:
      1) Entire disk for OS  (use separate disks for data)
      2) Split disk          (50 GiB OS + rest as bcachefs data)

    For manual installation, see the project documentation.

  '';
}
