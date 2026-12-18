{
  description = "ATNAS - NAS System built on NixOS and bcachefs";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

    # Tailscale advances independently from the appliance's system nixpkgs.
    # Only the Tailscale package is consumed from this input; the rest of the
    # system remains on the tested nixpkgs pin above.
    tailscale-nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    # ── bcachefs override (optional) ──────────────────────────────
    # Pinned to v1.39.7 release tag.
    # To revert to pure nixpkgs: comment out these two lines.
    # No other changes needed — bcachefs.nix defaults to pkgs.bcachefs-tools.
    bcachefs-tools.url = "github:koverstreet/bcachefs-tools/v1.39.7";
    bcachefs-tools.inputs.nixpkgs.follows = "nixpkgs";

    # ── lanzaboote (Secure Boot for NixOS) ─────────────────────────
    # Pinned but inert by default. The lanzaboote module is loaded
    # into every Atnas NixOS configuration so the `boot.lanzaboote.*`
    # option space exists, but `boot.lanzaboote.enable` stays false
    # unless the operator flips `atnas.secureBoot.enable = true`
    # (per-box opt-in, same shape as TPM2 binding). On boxes that
    # never opt in this is just a `flake.lock` entry and a few option
    # declarations — no boot path changes, no `lzbt` in the closure.
    #
    # Why pinned in atnas (not just in the wrapper): operators
    # shouldn't pick a lanzaboote rev — its protocol with sd-stub /
    # the firmware key formats / the install-hook contract are all
    # things Atnas needs to test against, so we own the version.
    #
    # nixpkgs.follows: keeps lanzaboote's nixpkgs aligned with
    # atnas's, so cachix-substituted artifacts match by content
    # hash and we don't ship a second nixpkgs in the closure.
    lanzaboote.url = "github:nix-community/lanzaboote/v1.2.0";
    lanzaboote.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { self, nixpkgs, tailscale-nixpkgs, bcachefs-tools, lanzaboote, ... }: let
    # Helper to build packages for a given system.
    #
    # The overlay wraps `fetchurl` so every curl invocation sends an
    # identifying User-Agent. crates.io enforces its long-standing
    # crawler policy (https://crates.io/policies) by rejecting
    # unidentifying UAs — `curl/X.Y.Z` is on the blocklist as of early
    # 2026, which makes `rustPlatform.importCargoLock` fail with HTTP
    # 403 for any crate tarball not already in the binary cache.
    # nixpkgs has a fix in flight (NixOS/nixpkgs#512735) but it will
    # take weeks to propagate; until then this overlay keeps every
    # PR that bumps a crate version unblocked.
    #
    # The UA matches the policy's recommended shape
    # (`appname (contact)`) so we don't need to dodge enforcement
    # again next time it tightens.
    mkPkgs = system: import nixpkgs {
      inherit system;
      overlays = [ (final: prev: {
        fetchurl = args:
          # Guard with isAttrs because some callers in nixpkgs (e.g.
          # makeOverridable wrappers / callPackage auto-call) pass a
          # function-shaped value here at evaluation time; only
          # actual fetch requests (attribute sets carrying url + hash)
          # get the User-Agent injection.
          if builtins.isAttrs args then
            prev.fetchurl (args // {
              curlOptsList = (args.curlOptsList or []) ++
                [ "-A" "atnas-engine-build (github.com/hnmrxz/atnas)" ];
            })
          else
            prev.fetchurl args;
      }) ];
    };
    atnas-version = (builtins.fromTOML (builtins.readFile ./engine/Cargo.toml)).workspace.package.version;
    rootLock = builtins.fromJSON (builtins.readFile ./flake.lock);

    # Where the installer sends an *installed* system: the `atnas` input of the
    # wrapper flake it writes to /etc/nixos on the target.
    #
    # Owner/repo live as a literal URL in nixos/system-flake/flake.nix.template
    # (`github:hnmrxz/atnas/...`) and are deliberately NOT rendered from a
    # placeholder here. An already-installed engine re-renders that template
    # from the copy it fetches upstream; a placeholder the old renderer does
    # not know would be written into `atnas.url` verbatim — the same trap
    # documented for @BCACHEFS_TOOLS_REF@ in the template itself.
    #
    # The ref is the release tag, not `main`: an ISO must install the tree it
    # was built from. A tag that does not exist fails loudly at install time
    # ("No commit found for SHA: vX.Y.Z"), so `build-iso.yml` refuses to build
    # unless that tag exists and points at the commit being built.
    installerAtnasRef = "v${atnas-version}";

    mkEngine = system: let
      pkgs = mkPkgs system;
      # The engine source plus the out-of-tree files it pulls in at
      # compile time:
      #   - `nixos/system-flake/flake.nix.template` and `flake.nix` are
      #     embedded via `include_str!` from `engine/atnas-system/src/update.rs`
      #     (wrapper-flake rendering + canonical bcachefs-tools ref).
      #   - `vendor/swagger-ui/` is embedded via `include_dir!` from
      #     `engine/atnas-engine/src/swagger_ui.rs` — the Swagger UI
      #     assets served at `/api/docs`.
      # Each path-up navigation walks out of `engine/` into the repo
      # root, so the Nix sandbox must contain these files at their
      # canonical relative positions for `cargo build` to compile.
      #
      # Why fileset.toSource (not just `src = ./.;`): the engine
      # source-hash only depends on engine sources + these few files.
      # Adding unrelated repo changes (docs, webui, nixos modules)
      # doesn't invalidate the Rust build cache.
      engineSrc = pkgs.lib.fileset.toSource {
        root = ./.;
        fileset = pkgs.lib.fileset.unions [
          ./engine
          ./nixos/system-flake/flake.nix.template
          ./flake.nix
          ./vendor/swagger-ui
        ];
      };
    in pkgs.rustPlatform.buildRustPackage {
      pname = "atnas-engine";
      version = atnas-version;
      src = engineSrc;
      # `engineSrc` unpacks to `source/`; cargo runs from the engine
      # subdirectory so it finds the workspace Cargo.toml.
      sourceRoot = "source/engine";
      cargoLock.lockFile = ./engine/Cargo.lock;
      # webauthn-rs (added for #289 PR #1) pulls openssl-sys
      # transitively via webauthn-rs-core's COSE signature
      # verification path. The Nix sandbox doesn't expose system
      # headers, so the `openssl-sys` build script needs pkg-config
      # to locate the openssl libs the rest of the closure already
      # depends on. `nativeBuildInputs` is the right home for
      # pkg-config (it runs at build time on the host); `openssl`
      # itself goes in `buildInputs` so its dev headers land in the
      # CFLAGS / LD path the build script reads.
      nativeBuildInputs = [ pkgs.pkg-config pkgs.makeWrapper ];
      buildInputs = [ pkgs.openssl ];
      # Runtime: `thumbnail.rs` gets a video's poster frame by running `ffmpeg`
      # by bare name on PATH — the same lookup the engine already uses for
      # dmidecode/lsusb/smartctl, whose binaries come from the NixOS unit's
      # `path`. Wrapping this package with a headless ffmpeg on PATH makes the
      # decoder part of the engine's own closure (`nix why-depends .#engine`
      # proves the edge, and a custom engine build still works by finding
      # ffmpeg on the unit PATH or via ATNAS_FFMPEG). `ffmpeg-headless` is
      # chosen deliberately: no X11/SDL, ~300 MiB of closure on a 3.8 GB
      # appliance instead of ~1.0 GiB for the full ffmpeg.
      postFixup = ''
        wrapProgram $out/bin/atnas-engine \
          --prefix PATH : ${pkgs.lib.makeBinPath [ pkgs.ffmpeg-headless ]}
      '';
      # `rustPlatform.buildRustPackage` defaults to `doCheck = true`,
      # which runs `cargo test` in the test profile after the build
      # phase has already compiled everything in the release profile.
      # Different cargo profile → different cfg → different artifact
      # hashes → no sharing between phases → every crate gets compiled
      # twice (test-profile then release-profile). ~9 minutes per arch
      # on the CI runners.
      #
      # The test pass/fail signal is already covered by the standalone
      # `Engine (fmt, clippy, test)` CI job, which runs
      # `cargo test --workspace --all-targets` on a vanilla Ubuntu
      # runner. The Nix sandbox build phase still runs (this only
      # gates the check phase), so the sandbox-visibility gate — the
      # point of `nix-engine-build.yml`, catching `-sys` crates with
      # missing nix-side deps like openssl-sys → pkg-config + openssl
      # above — is unaffected. What's lost is narrowly "tests pass
      # even inside the hermetic sandbox", and the engine's test suite
      # isn't sandbox-fragile.
      doCheck = false;
      # Bake the flake's source rev into the engine binary as
      # ATNAS_GIT_SHA, picked up by engine/atnas-system/build.rs and
      # exposed at runtime via option_env!. The engine uses this as
      # the authoritative answer to "what atnas rev am I" — see the
      # check() flow in update.rs. `self.rev` is set when the flake
      # tree is clean (committed); `self.dirtyRev` is set when
      # uncommitted changes are present (cargo / dev iteration); the
      # final "unknown" fallback is for flakes evaluated without git
      # at all (extremely unusual but possible).
      ATNAS_GIT_SHA = self.rev or self.dirtyRev or "unknown";
      meta = {
        description = "ATNAS NAS engine";
        license = pkgs.lib.licenses.gpl3Only;
      };
    };

    mkWebui = system: let pkgs = mkPkgs system; in pkgs.buildNpmPackage {
      pname = "atnas-webui";
      version = atnas-version;
      src = ./webui;
      npmDepsHash = "sha256-BClJz80cv9XBNDe+syBRkdm836ai2JcmWDQCJ7JGT5A=";
      npmFlags = [ "--legacy-peer-deps" ];
      buildPhase = ''
        npm run prepare
        npm run build
      '';
      installPhase = ''
        mkdir -p $out/share/atnas-webui
        cp -r build/* $out/share/atnas-webui/
      '';
    };

    mkBcachefsTools = system: let
      pkgs = mkPkgs system;
      # Override nixpkgs' bcachefs-tools with HEAD source from the flake input.
      # Using the nixpkgs package as the base preserves the `dkms` output and
      # `passthru.kernelModule` that the NixOS bcachefs module needs to build
      # the out-of-tree DKMS kernel module automatically via boot.bcachefs.package.
      # importCargoLock reads Cargo.lock directly — no pre-computed vendor hash needed.
      #
      # CONFIG_BCACHEFS_QUOTA: bcachefs is an out-of-tree DKMS module, so
      # its own Kconfig is never processed by the host kernel's build system.
      # We patch the DKMS Makefile to inject -DCONFIG_BCACHEFS_QUOTA directly,
      # enabling the VFS quotactl_ops (sb->s_qcop) that setquota/repquota need.
      base = pkgs.bcachefs-tools.overrideAttrs (old: let
        sourceVersion = (builtins.fromTOML (builtins.readFile "${bcachefs-tools}/Cargo.toml")).package.version;
        sourceCargoLock = builtins.fromTOML (builtins.readFile "${bcachefs-tools}/Cargo.lock");
        hasPinnedFuser = builtins.any
          (package: package.name == "fuser"
            && package.version == "0.17.0"
            && (package.source or "") == "git+https://github.com/koverstreet/fuser?branch=destroy-before-reply#88195892644d78da0f90c84ad52fbe916cbd1886")
          (sourceCargoLock.package or []);
      in {
        version = sourceVersion;
        src = bcachefs-tools;
        cargoDeps = pkgs.rustPlatform.importCargoLock {
          lockFile = "${bcachefs-tools}/Cargo.lock";
          # v1.39.7 pins koverstreet/fuser's destroy-before-reply branch in
          # Cargo.lock (88195892644d78da0f90c84ad52fbe916cbd1886).
          # Operators may override bcachefs to older releases without this
          # Git dependency. Do not supply an unused output hash in that case.
          outputHashes = pkgs.lib.optionalAttrs hasPinnedFuser {
            "fuser-0.17.0" = "sha256-ncPvPzPNBGTaZ7PDJW8+RkPKtnYuxIm/svRUE3wkunI=";
          };
        };
        # bcachefs-tools v1.38.3 added libunwind as a pkg-config dep
        # (Makefile:113 fails with "pkg-config error: libunwind" without it).
        # Nixpkgs' base derivation hasn't picked this up yet, so we add it
        # to buildInputs here so the override builds against the new release.
        buildInputs = (old.buildInputs or []) ++ [ pkgs.libunwind ];
        # v1.38.8 drives the `bindgen` CLI from fs/build.rs (codegen.rs
        # execs $BINDGEN, default "bindgen") instead of using bindgen as
        # a build-dependency library. rust-bindgen is the wrapped binary
        # with its libclang plumbing included.
        nativeBuildInputs = (old.nativeBuildInputs or []) ++ [ pkgs.rust-bindgen ];
        # v1.39.3 adds a mount generator. Keep it in this derivation's output
        # instead of the read-only systemd package returned by pkg-config.
        makeFlags = (old.makeFlags or []) ++ [
          "PKGCONFIG_GENERATORDIR=$(out)/lib/systemd/system-generators"
        ];
      });
    in base.overrideAttrs (old: {
      passthru = old.passthru // {
        # kernelModule must mirror nixpkgs' kernel-module.nix argument set so
        # `callPackage` fills them and we can forward them to the wrapped
        # derivation. nixpkgs added `rustPlatform` here (bcachefs's kernel
        # module is gaining Rust) — forward it too, or eval fails with
        # "called without required argument 'rustPlatform'". Keep this in
        # sync with pkgs/by-name/bc/bcachefs-tools/kernel-module.nix.
        kernelModule = { lib, stdenv, kernelModuleMakeFlags, kernel, rustPlatform }:
          (old.passthru.kernelModule {
            inherit lib stdenv kernelModuleMakeFlags kernel rustPlatform;
          }).overrideAttrs (kOld: {
            postPatch = (kOld.postPatch or "") + ''
              # Quota needs no patching since v1.38.8: fs/Makefile enables
              # CONFIG_BCACHEFS_QUOTA for DKMS builds whenever the host
              # kernel has CONFIG_QUOTA (NixOS kernels do), routed through
              # bcachefs-config-cppflags so the C compile and bindgen agree
              # on struct layout. Any future config injection here must use
              # that variable too — a bare `ccflags-y +=` diverges from
              # bindgen and corrupts memory silently (see fs/Makefile).
              # @ATNAS_DEBUG_CHECKS_LINE@
            '';
          });
      };
    });

    mkInstaller = system: let
      pkgs = mkPkgs system;
      template = builtins.readFile ./nixos/system-flake/flake.nix.template;
      hashBody = pkgs.lib.concatStringsSep "\n" (
        builtins.filter
          (line: !(pkgs.lib.hasInfix "@WRAPPER_FLAKE_VERSION@" line))
          (pkgs.lib.splitString "\n" (pkgs.lib.removeSuffix "\n" template))
      );
      wrapperVersion = "sha256-${builtins.substring 0 16 (builtins.hashString "sha256" hashBody)}";
      renderedFlake = builtins.replaceStrings
        [ "@ATNAS_VERSION@" "@LOCAL_SYSTEM@" "@WRAPPER_FLAKE_VERSION@" ]
        [ installerAtnasRef system wrapperVersion ]
        template;
      systemFlake = pkgs.runCommand "atnas-installer-system-flake" {} ''
        mkdir -p "$out"
        cp ${./nixos/system-flake/hardware-configuration.nix} "$out/hardware-configuration.nix"
        cp ${./nixos/system-flake/networking.nix} "$out/networking.nix"
        cp ${pkgs.writeText "atnas-system-flake.nix" renderedFlake} "$out/flake.nix"
      '';
    in pkgs.writeShellApplication {
      name = "atnas-install";
      runtimeInputs = with pkgs; [
        coreutils
        dosfstools
        e2fsprogs
        gawk
        gnugrep
        gnused
        gptfdisk
        jq
        nix
        nixos-install-tools
        parted
        systemd
        util-linux
      ];
      text = ''
        export ATNAS_INSTALL_SYSTEM=${system}
        export ATNAS_SYSTEM_FLAKE=${systemFlake}
        export ATNAS_INSTALL_BOOT_HELPER=${./nixos/installer-boot.sh}
        exec ${pkgs.bash}/bin/bash ${./nixos/installer.sh} "$@"
      '';
    };

    mkNixosConfigs = system: let
      pkgs = mkPkgs system;
      atnas-engine = mkEngine system;
      atnas-webui = mkWebui system;
      atnas-bcachefs-tools = mkBcachefsTools system;
      atnas-tailscale = tailscale-nixpkgs.legacyPackages.${system}.tailscale;
      installerSystemFlakeNix = builtins.replaceStrings
        [ "@ATNAS_VERSION@" "@LOCAL_SYSTEM@" ]
        [ installerAtnasRef system ]
        (builtins.readFile ./nixos/system-flake/flake.nix.template);
      # No seed flake.lock is bundled. PR #343 tried a minimal seed
      # (just atnas pre-resolved); install-time `nix flake lock` then
      # tripped on `nixpkgs follows non-existent input atnas/nixpkgs`
      # because atnas's own input subgraph wasn't in the wrapper's
      # lock either. Iterating the bundle further reintroduces the
      # follows-shape gymnastics PRs #340/#341 went through and the
      # class of bug they kept missing.
      #
      # iso.nix runs `nix flake lock` after bootstrap-system-flake
      # writes flake.nix and before nixos-install starts. Without a
      # seed lock to disagree with, nix builds the entire transitive
      # graph from the rendered template's input declarations
      # — fetching atnas + nixpkgs + bcachefs-tools from upstream.
      # That's ~20s of install-time network the operator's box can
      # afford (the install already needs network for binary cache
      # substitution).
      atnasSystemFlakeSnapshot = pkgs.runCommand "atnas-system-flake-snapshot" {} ''
        mkdir -p "$out"
        cp ${self}/flake.nix "$out/flake.nix"
        cp ${self}/flake.lock "$out/flake.lock"
      '';
      installerSystemFlake = pkgs.runCommand "atnas-system-flake" {} ''
        mkdir -p "$out"
        cp ${./nixos/system-flake/hardware-configuration.nix} "$out/hardware-configuration.nix"
        cp ${./nixos/system-flake/networking.nix} "$out/networking.nix"
        cp ${pkgs.writeText "atnas-system-flake.nix" installerSystemFlakeNix} "$out/flake.nix"
      '';
    in rec {
      # Full Atnas appliance configuration
      atnas = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = { inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools atnas-tailscale atnasSystemFlakeSnapshot lanzaboote; };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix

          ./nixos/modules/atnas.nix
          ./nixos/configuration.nix
        ];
      };

      atnas-rootfs = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = { inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools atnas-tailscale atnasSystemFlakeSnapshot lanzaboote; };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          ./nixos/modules/atnas.nix
          ./nixos/configuration.nix
          ({ lib, ... }: {
            boot.isContainer = true;
            # `boot.isContainer = true` flips
            # `networking.useHostResolvConf` to true by default (so
            # containers inherit the host's DNS), but atnas.nix also
            # enables systemd-resolved — and the two trip the
            # "Using host resolv.conf is not supported with
            # systemd-resolved" assertion.  This rootfs is bundled
            # into the ISO as a store path, so the failed assertion
            # blocks every ISO build.  Force-disable host resolv.conf
            # here; nothing actually consumes /etc/resolv.conf inside
            # this container payload (it's a pre-built closure, not
            # a running container).
            networking.useHostResolvConf = lib.mkForce false;
          })
        ];
      };

      # ISO image for installation
      atnas-iso = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = {
          inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools nixpkgs;
          atnas-rootfs-toplevel = atnas-rootfs.config.system.build.toplevel;
          installerSystemFlake = installerSystemFlake;
        };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          "${nixpkgs}/nixos/modules/installer/cd-dvd/installation-cd-minimal.nix"
          ./nixos/iso.nix
        ];
      };

      # Alternative ISO with systemd-boot for hardware where GRUB EFI fails
      # (e.g. ODROID H3 with JSL firmware)
      # Build: nix build .#nixosConfigurations.atnas-iso-sd.config.system.build.isoImage
      atnas-iso-sd = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = {
          inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools nixpkgs;
          atnas-rootfs-toplevel = atnas-rootfs.config.system.build.toplevel;
          installerSystemFlake = installerSystemFlake;
        };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          "${nixpkgs}/nixos/modules/installer/cd-dvd/installation-cd-minimal.nix"
          ./nixos/iso.nix
          ({ lib, ... }: {
            # Use systemd-boot instead of GRUB for EFI
            boot.loader.grub.enable = lib.mkForce false;
            boot.loader.systemd-boot.enable = lib.mkForce true;
          })
        ];
      };

      # ISO for INTERRUPT/FAILURE DRILLS (B5, C5-adjacent), not for users.
      #
      # The shipped ISO is deliberately not drivable from a serial console: its
      # kernel command line has no `console=ttyS0`, and its root account is not
      # auto-logged-in on the serial getty. B5 (single-disk loss → degraded pool
      # → rebuild) needs a shell inside a bcachefs-capable guest, and three
      # attempts to get one through the shipped image are recorded in
      # atnas/ROADMAP-1.0.md §B5-注. This variant removes the obstacle:
      #
      #   qemu-system-x86_64 -m 4096 -smp 2 \
      #     -drive file=atnas-drill.iso,media=cdrom,readonly=on \
      #     -drive file=pool-a.img,format=raw,if=virtio \
      #     -drive file=pool-b.img,format=raw,if=virtio \
      #     -serial unix:/tmp/drill.sock,server,nowait -display none
      #   socat - UNIX-CONNECT:/tmp/drill.sock      # root shell on the console
      atnas-iso-drill = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = {
          inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools nixpkgs;
          atnas-rootfs-toplevel = atnas-rootfs.config.system.build.toplevel;
          installerSystemFlake = installerSystemFlake;
        };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          "${nixpkgs}/nixos/modules/installer/cd-dvd/installation-cd-minimal.nix"
          ./nixos/iso.nix
          ({ lib, pkgs, ... }: {
            # Everything the boot produces goes to the serial console, so a drill
            # can read it without a framebuffer.
            boot.kernelParams = [ "console=ttyS0,115200" ];
            # And the console is a root shell: no login, no password, no getty
            # prompt to answer. This is a drill image; it must never ship.
            systemd.services."serial-getty@ttyS0" = {
              enable = true;
              serviceConfig = {
                ExecStart = lib.mkForce [
                  "${pkgs.util-linux}/bin/agetty --autologin root --noclear --keep-baud 115200,57600,38400 %I $TERM"
                ];
                Type = "simple";
                Restart = "always";
                RestartSec = 0;
                UtmpIdentifier = "%I";
                TTYPath = "/dev/%I";
                TTYReset = "yes";
                TTYVHangup = "yes";
                TTYVTDisallocate = "yes";
              };
            };
          })
        ];
      };

      # QEMU VM for testing
      atnas-vm = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = { inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools atnas-tailscale atnasSystemFlakeSnapshot lanzaboote; };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix

          ./nixos/modules/atnas.nix
          ./nixos/configuration.nix
          ./nixos/vm.nix
        ];
      };

      # Cloud/CI disk image (Oracle Cloud compatible)
      atnas-cloud = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs = { inherit atnas-engine atnas-webui atnas-version atnas-bcachefs-tools atnas-tailscale atnasSystemFlakeSnapshot lanzaboote; };
        modules = [
          "${nixpkgs}/nixos/modules/virtualisation/oci-image.nix"
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          ./nixos/modules/atnas.nix
          ./nixos/tls.nix
          ./nixos/cloud.nix
        ];
      };
    };

  in {
    # Export packages for both architectures
    packages.x86_64-linux = {
      engine = mkEngine "x86_64-linux";
      webui = mkWebui "x86_64-linux";
      bcachefs-tools = mkBcachefsTools "x86_64-linux";
      tailscale = tailscale-nixpkgs.legacyPackages.x86_64-linux.tailscale;
      installer = mkInstaller "x86_64-linux";
      atnas-rootfs = (mkNixosConfigs "x86_64-linux").atnas-rootfs.config.system.build.toplevel;
      atnas-cloud-image = (mkNixosConfigs "x86_64-linux").atnas-cloud.config.system.build.OCIImage;
      default = mkEngine "x86_64-linux";
    };

    packages.aarch64-linux = {
      engine = mkEngine "aarch64-linux";
      webui = mkWebui "aarch64-linux";
      bcachefs-tools = mkBcachefsTools "aarch64-linux";
      tailscale = tailscale-nixpkgs.legacyPackages.aarch64-linux.tailscale;
      installer = mkInstaller "aarch64-linux";
      atnas-rootfs = (mkNixosConfigs "aarch64-linux").atnas-rootfs.config.system.build.toplevel;
      atnas-cloud-image = (mkNixosConfigs "aarch64-linux").atnas-cloud.config.system.build.OCIImage;
      default = mkEngine "aarch64-linux";
    };

    # NixOS module
    nixosModules = {
      # Canonical name is `atnas`; `atnas` stays as an alias for configurations
      # written against the pre-rebrand module set (issue #12).
      atnas = ./nixos/modules/atnas.nix;
      atnas = ./nixos/modules/atnas.nix;
      bcachefs = ./nixos/modules/bcachefs.nix;
      linuxquota = ./nixos/modules/linuxquota.nix;
      appliance-base = ./nixos/appliance-base.nix;
    };

    # NixOS configurations for both architectures.
    #
    # `atnas*` are the pre-rebrand configuration names and stay resolvable for
    # at least two releases: the appliance itself rebuilds with
    # `nixos-rebuild switch --flake /etc/nixos#atnas` today, CI pins
    # `.#nixosConfigurations.atnas*`, and UPDATE.md documents them. `atnas*` is
    # the canonical set going forward. Both keys point at the *same*
    # `nixosSystem` value, so evaluation and the built closures are identical —
    # there is no second definition to drift.
    nixosConfigurations = let
      canonical = (mkNixosConfigs "x86_64-linux") // (
        let configs = mkNixosConfigs "aarch64-linux"; in {
          "atnas-aarch64" = configs.atnas;
          "atnas-rootfs-aarch64" = configs.atnas-rootfs;
          "atnas-iso-aarch64" = configs.atnas-iso;
          "atnas-vm-aarch64" = configs.atnas-vm;
          "atnas-cloud-aarch64" = configs.atnas-cloud;
        }
      );
    in canonical // {
      # Pre-rebrand keys, kept as aliases (not second definitions): an installed
      # box still rebuilds with `nixos-rebuild switch --flake /etc/nixos#atnas`,
      # and a wrapper flake written before the rebrand names `atnas` too. Each
      # value is the *same* `nixosSystem` the `atnas*` key above returns, so the
      # closures are identical and cannot drift.
      atnas = canonical.atnas;
      atnas-rootfs = canonical.atnas-rootfs;
      atnas-iso = canonical.atnas-iso;
      atnas-iso-sd = canonical.atnas-iso-sd;
      atnas-vm = canonical.atnas-vm;
      atnas-cloud = canonical.atnas-cloud;
      atnas-aarch64 = canonical.atnas-aarch64;
      atnas-rootfs-aarch64 = canonical.atnas-rootfs-aarch64;
      atnas-iso-aarch64 = canonical.atnas-iso-aarch64;
      atnas-vm-aarch64 = canonical.atnas-vm-aarch64;
      atnas-cloud-aarch64 = canonical.atnas-cloud-aarch64;
    };

    # Integration tests built via `nix build .#checks.x86_64-linux.<name>`.
    # Run by .github/workflows/integration.yml on push to main + manual dispatch.
    checks.x86_64-linux = let
      pkgs = mkPkgs "x86_64-linux";
      atnas-engine = mkEngine "x86_64-linux";
      atnas-webui = mkWebui "x86_64-linux";
      atnas-bcachefs-tools = mkBcachefsTools "x86_64-linux";
      atnas-tailscale = tailscale-nixpkgs.legacyPackages.x86_64-linux.tailscale;

      # ── `services.atnas` → `services.atnas` alias probe (issue #12 item 1) ──
      #
      # Two real NixOS evaluations of the appliance module set. The only
      # difference is which option namespace the test module writes:
      # `services.atnas.*` (deprecated, must keep working for >= 2 releases)
      # or `services.atnas.*`. The serialized material below must be
      # byte-identical — that is what "the alias produces the same systemd
      # units and config files" means, and it is why the alias is declared per
      # leaf instead of once on the parent path.
      aliasProbeValues = legacy: { lib, ... }:
        let
          ns = if legacy then "atnas" else "atnas";
          values = {
            enable = true;
            engine = {
              logLevel = "atnas_engine=debug,atnas_system=debug";
              port = 2137;
            };
            webui = {
              port = 443;
              httpPort = 8080;
            };
            storage.mountBase = "/fs";
            nfs.enable = true;
            smb.enable = true;
            iscsi.enable = true;
            nvmeof.enable = true;
            nut.enable = false;
            watchdog.enable = true;
            tailscale.enable = true;
            tls.selfSigned = true;
          };
        in {
          services = { "${ns}" = values; };
          # Silence the unrelated "stateVersion is not set" warning so the
          # warnings list below is only about the rename.
          system.stateVersion = "24.11";
        };
      aliasProbeConfig = legacy: (nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        specialArgs = {
          inherit atnas-engine atnas-webui atnas-bcachefs-tools atnas-tailscale;
          atnas-version = "alias-probe";
        };
        modules = [
          ./nixos/modules/bcachefs.nix
          ./nixos/modules/linuxquota.nix
          ./nixos/modules/atnas.nix
          (aliasProbeValues legacy)
        ];
      }).config;
      aliasProbeDump = legacy:
        let
          c = aliasProbeConfig legacy;
          lib = nixpkgs.lib;
          ours = lib.filterAttrs (n: _: lib.hasPrefix "atnas-" n) c.systemd.services;
        in builtins.toJSON {
          # The values set through the option namespace, read back from the
          # canonical (`services.atnas`) path.
          namespace = {
            enable = c.services.atnas.enable;
            enginePort = c.services.atnas.engine.port;
            engineLogLevel = c.services.atnas.engine.logLevel;
            webuiPort = c.services.atnas.webui.port;
            webuiHttpPort = c.services.atnas.webui.httpPort;
            mountBase = c.services.atnas.storage.mountBase;
            nfs = c.services.atnas.nfs.enable;
            smb = c.services.atnas.smb.enable;
            watchdog = c.services.atnas.watchdog.enable;
            tailscale = c.services.atnas.tailscale.enable;
          };
          # The generated firewall baseline (a config file written by the
          # module, not just a unit property).
          nftablesRuleset = c.networking.nftables.ruleset;
          # Every atnas-* unit: ordering, aliases, ExecStart, environment,
          # StateDirectory. If the alias dropped or invented a definition these
          # would differ.
          unitNames = builtins.attrNames c.systemd.services;
          units = builtins.mapAttrs (n: v: {
            inherit (v) aliases after before wants requires partOf wantedBy description;
            serviceConfig = v.serviceConfig;
            environment = v.environment;
            path = map toString v.path;
          }) ours;
          # Generated /etc files (text ones only): same config files, same
          # content.
          etc = builtins.mapAttrs (n: v: v.text or null)
            (lib.filterAttrs (_: v: v ? text) c.environment.etc);
        };
      # The dumps contain interpolated store paths (ExecStart, unit paths, /etc
      # sources). Keeping that string context would make the check's inputs
      # depend on the whole appliance closure (samba, docker, qemu …) and turn a
      # pure evaluation check into a multi-hour build, so the context is
      # deliberately discarded: these files are evidence, not build inputs.
      aliasProbeBaseline = pkgs.writeText "atnas-alias-legacy-option-names.json"
        (builtins.unsafeDiscardStringContext (aliasProbeDump true));
      aliasProbeCanonical = pkgs.writeText "atnas-alias-new-option-names.json"
        (builtins.unsafeDiscardStringContext (aliasProbeDump false));
      # `mkRenamedOptionModule` surfaces its notice through NixOS's warnings
      # list (nixpkgs lib/modules.nix `doRename`), not as an eval trace. Assert
      # the notice exists for the deprecated namespace and that the canonical
      # namespace does not mention the old name at all.
      aliasProbeLegacyWarnings = (aliasProbeConfig true).warnings;
      aliasProbeNewWarnings = (aliasProbeConfig false).warnings;
      aliasProbeLegacyWarnsRename =
        nixpkgs.lib.any (w: nixpkgs.lib.hasInfix "services.atnas" w) aliasProbeLegacyWarnings;
      aliasProbeNewWarnsOldName =
        nixpkgs.lib.any (w: nixpkgs.lib.hasInfix "services.atnas" w) aliasProbeNewWarnings;
      boolStr = b: if b then "1" else "0";
      aliasProbeLegacyWarningsFile = pkgs.writeText "atnas-alias-legacy-warnings.txt"
        (builtins.unsafeDiscardStringContext
          (nixpkgs.lib.concatStringsSep "\n" aliasProbeLegacyWarnings + "\n"));
    in {
      # Issue #12 item 1: the deprecated option namespace must evaluate to the
      # same configuration as the new one (byte-identical serialization).
      option-alias = pkgs.runCommand "atnas-option-alias" {
        nativeBuildInputs = [ pkgs.diffutils ];
      } ''
        mkdir -p "$out"
        if ! diff -u ${aliasProbeBaseline} ${aliasProbeCanonical} > "$out/diff.txt"; then
          cat "$out/diff.txt" >&2
          echo "ERROR: services.atnas.* and services.atnas.* evaluate differently" >&2
          exit 1
        fi
        cp ${aliasProbeBaseline} "$out/legacy-option-names.json"
        cp ${aliasProbeCanonical} "$out/new-option-names.json"
        # The deprecated namespace must actually tell the operator about the
        # rename; the canonical namespace must not mention the old name.
        test "${boolStr aliasProbeLegacyWarnsRename}" = 1
        test "${boolStr aliasProbeNewWarnsOldName}" = 0
        cp ${aliasProbeLegacyWarningsFile} "$out/deprecation-warnings.txt"
        {
          echo "services.atnas.* and services.atnas.* produce identical config"
          echo "legacy sha256: $(sha256sum "$out/legacy-option-names.json" | cut -d' ' -f1)"
          echo "new    sha256: $(sha256sum "$out/new-option-names.json" | cut -d' ' -f1)"
          echo "deprecation warnings raised by the old namespace: $(wc -l < "$out/deprecation-warnings.txt") (see deprecation-warnings.txt)"
        } | tee "$out/README"
      '';

      # Issue #12 item 6: the firewall table is `inet atnas`. The only surviving
      # reference to the old name may be the `destroy table inet atnas`
      # migration line, in both the NixOS boot baseline and the engine's own
      # rebuild transaction — anything that *creates*, adds to, flushes or
      # lists the old table would leave orphaned rules behind an upgrade.
      firewall-table-rename =
        let
          lib = nixpkgs.lib;
          ruleset = (mkNixosConfigs "x86_64-linux").atnas.config.networking.nftables.ruleset;
          engineFirewall = builtins.readFile ./engine/atnas-system/src/firewall.rs;
          engineDhcpRelay = builtins.readFile ./engine/atnas-system/src/network/dhcp_relay.rs;
          maintenance = builtins.readFile ./nixos/modules/atnas-maintenance.nix;
          forbidden = [
            "table inet atnas {"
            "add rule inet atnas"
            "list table inet atnas"
            "flush chain inet atnas"
          ];
          hasForbidden = text: lib.any (needle: lib.hasInfix needle text) forbidden;
          bool = b: if b then "1" else "0";
        in
        pkgs.runCommand "atnas-firewall-table-rename" { } ''
          test "${bool (hasForbidden ruleset)}" = 0
          test "${bool (hasForbidden engineFirewall)}" = 0
          test "${bool (hasForbidden engineDhcpRelay)}" = 0
          test "${bool (hasForbidden maintenance)}" = 0
          # The generated baseline builds the new table and drops the old one.
          test "${bool (lib.hasInfix "table inet atnas {" ruleset)}" = 1
          test "${bool (lib.hasInfix "destroy table inet atnas" ruleset)}" = 1
          # The engine's rebuild transaction drops the old table too, so an
          # orphan cannot survive an engine-side firewall apply either.
          test "${bool (lib.hasInfix "destroy table inet atnas" engineFirewall)}" = 1
          echo "firewall table rename verified (only the migration drop mentions inet atnas)"
          touch "$out"
        '';

      # Issue #12 item 4: the pure decision table and the filesystem behaviour
      # of the /var/lib/atnas -> /var/lib/atnas migration. No appliance needed.
      state-migration = pkgs.runCommand "atnas-state-migration-test" {
        nativeBuildInputs = [ pkgs.bash pkgs.coreutils pkgs.util-linux pkgs.glibc.bin ];
      } ''
        bash ${./nixos/tests/state-migration.sh} ${./nixos/scripts/atnas-migrate-state.sh}
        touch "$out"
      '';

      # target.service is restored only after the engine has remapped persisted
      # LUN identities. NixOS must not independently restart an active changed
      # unit during a generation switch or it races the engine's quiesce step.
      iscsi-engine-owned-lifecycle = let
        restartIfChanged =
          (mkNixosConfigs "x86_64-linux").atnas.config.systemd.services.target.restartIfChanged;
      in pkgs.runCommand "iscsi-engine-owned-lifecycle" {} ''
        test "${nixpkgs.lib.boolToString restartIfChanged}" = false
        touch "$out"
      '';
      tailscale-independent-package = let
        config = (mkNixosConfigs "x86_64-linux").atnas.config;
        expected = tailscale-nixpkgs.legacyPackages.x86_64-linux.tailscale;
        moduleArgs = builtins.functionArgs (import ./nixos/modules/atnas.nix);
      in pkgs.runCommand "tailscale-independent-package" {} ''
        test "${config.services.atnas.tailscale.package}" = "${expected}"
        test "${nixpkgs.lib.boolToString config.systemd.services.atnas-tailscale.stopIfChanged}" = false
        test "${nixpkgs.lib.boolToString (moduleArgs ? atnas-tailscale)}" = false
        touch "$out"
      '';
      bcachefs-smoke = import ./nixos/tests/bcachefs-smoke.nix {
        inherit pkgs atnas-bcachefs-tools;
      };
      appliance-smoke = import ./nixos/tests/appliance-smoke.nix {
        inherit pkgs atnas-engine atnas-webui atnas-bcachefs-tools;
        atnas-tailscale = tailscale-nixpkgs.legacyPackages.x86_64-linux.tailscale;
      };
      ad-dc = import ./nixos/tests/ad-dc.nix {
        inherit pkgs atnas-engine atnas-webui atnas-bcachefs-tools;
      };
      dhcp-relay = import ./nixos/tests/dhcp-relay.nix {
        inherit pkgs atnas-engine atnas-webui atnas-bcachefs-tools;
      };
      recovery-material = import ./nixos/tests/recovery-material.nix {
        inherit pkgs;
      };
    };
  };
}
