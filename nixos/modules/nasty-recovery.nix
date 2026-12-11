{ config, lib, pkgs, ... }:

{
  config = lib.mkIf config.services.atnas.enable {
    environment.systemPackages = [ (import ../packages/recovery.nix { inherit pkgs; }) ];
  };
}
