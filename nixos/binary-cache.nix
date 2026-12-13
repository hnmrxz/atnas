# Binary cache policy.
#
# Until 2026-12, this module set the substituters to the upstream project's Cachix
# cache (`nasty.cachix.org`) and trusted its public key. That is not acceptable for
# a project that ships its own nixpkgs pin: another project's key then decides which
# prebuilt store paths this system will accept, and the CI workflows were even
# pushing *ATNAS* builds into that cache (`name: nasty`, issue #11).
#
# The upstream cache is now removed. The default Nix substituter
# (`cache.nixos.org`) still serves nixpkgs artifacts; ATNAS's own outputs are built
# locally until a cache exists. When one does — self-hosted or a Cachix cache owned
# by this project — set the two options below; both must be provided together,
# because a substituter without its trusted key is a cache Nix will refuse.
#
#   atnas.binaryCache = {
#     substituters = [ "https://atnas.cachix.org" ];
#     trustedPublicKeys = [ "atnas.cachix.org-1:…" ];
#   };
{ lib, config, ... }:

let
  cfg = config.atnas.binaryCache;
in
{
  options.atnas.binaryCache = {
    substituters = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Additional binary caches this appliance trusts. Empty (the default) means
        only Nix's built-in substituters, i.e. no ATNAS-owned cache yet.
      '';
      example = [ "https://atnas.cachix.org" ];
    };
    trustedPublicKeys = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Public keys for `substituters`, in the same order of trust. Setting one
        without a key (or vice versa) is a configuration mistake, not a warning.
      '';
      example = [ "atnas.cachix.org-1:…" ];
    };
  };

  config = lib.mkIf (cfg.substituters != [ ]) {
    assertions = [
      {
        assertion = cfg.trustedPublicKeys != [ ];
        message = "atnas.binaryCache.trustedPublicKeys must be set when substituters are configured";
      }
      {
        assertion = builtins.length cfg.substituters == builtins.length cfg.trustedPublicKeys;
        message = "atnas.binaryCache: one trusted key per substituter";
      }
    ];
    nix.settings = {
      substituters = cfg.substituters;
      trusted-public-keys = cfg.trustedPublicKeys;
    };
  };
}
