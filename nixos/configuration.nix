{ config, lib, pkgs, atnas-engine, atnas-webui ? null, ... }:

{
  imports = [
    ./binary-cache.nix
    ./hardware-configuration.nix
    ./networking.nix
    ./tls.nix
    ./appliance-base.nix
  ];
}
