# Cloud disk image configuration for ATNAS.
# Uses the NixOS OCI image module which handles boot, serial console,
# filesystem layout, and cloud-init automatically.
#
# Build:
#   nix build .#packages.x86_64-linux.atnas-cloud-image
#
# The resulting image has:
#   - ATNAS engine + WebUI running on boot
#   - DHCP networking
#   - SSH enabled (key-based auth only)
#   - cloud-init for provider provisioning
#   - No pre-configured storage pool
#
# CI builds opt in to known credentials (root password "atnas", password SSH)
# by passing ATNAS_CLOUD_TESTING_CREDS=1 in the build environment. Production
# images must never be built with this flag.

{ config, lib, pkgs, atnas-engine, atnas-webui ? null, atnas-version ? "dev", ... }:

let
  # Refuse to bake known-bad credentials unless the operator explicitly opts in
  # at build time. ATNAS_CLOUD_TESTING_CREDS is canonical; the pre-rebrand
  # NASTY_CLOUD_TESTING_CREDS is still honoured because the build environment
  # that sets it (.github/workflows) is outside this change.
  testingCreds =
    (builtins.getEnv "ATNAS_CLOUD_TESTING_CREDS") == "1"
    || (builtins.getEnv "NASTY_CLOUD_TESTING_CREDS") == "1";
in
{
  networking.hostName = "atnas-cloud";

  # Default: SSH key-based root login, no password auth.
  # CI: opts in to a known root password via ATNAS_CLOUD_TESTING_CREDS=1.
  users.users.root.initialPassword = lib.mkIf testingCreds "atnas";
  services.openssh = {
    enable = true;
    settings = {
      PermitRootLogin = if testingCreds then "yes" else "prohibit-password";
      PasswordAuthentication = testingCreds;
    };
  };
  networking.firewall.allowedTCPPorts = [ 22 ];

  warnings = lib.optional testingCreds
    "cloud.nix: ATNAS_CLOUD_TESTING_CREDS=1 is set — image will ship root:atnas and password SSH. DO NOT publish this image.";

  services.atnas = {
    enable = true;
    engine = {
      package = atnas-engine;
      port = 2137;
      logLevel = "atnas_engine=info,atnas_storage=info,atnas_sharing=info,atnas_snapshot=info,atnas_system=info,atnas_apps=info,tower_http=info";
    };
    webui.package = atnas-webui;
    storage.mountBase = "/storage";
    nfs.enable = true;
    smb.enable = true;
    iscsi.enable = true;
    nvmeof.enable = true;
    # Build the NUT units so enabling the UPS protocol works (engine-
    # managed, only run when toggled on). Valid on cloud for remote-mode
    # monitoring of a network UPS. See #512.
    nut.enable = true;
    watchdog.enable = true;
  };

  # No mDNS/Avahi on cloud — no local network discovery needed
  services.avahi.enable = lib.mkForce false;

  system.nixos.distroName = "ATNAS";
  system.nixos.distroId = "atnas";
  # Same boot-menu rename as appliance-base. Falls back to "dev"
  # when consumed standalone outside the flake's specialArgs.
  system.nixos.label = "v${atnas-version}";
  system.stateVersion = "24.11";
}
