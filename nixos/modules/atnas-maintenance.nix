{ config, lib, pkgs, utils, ... }:

let
  flag = "/var/lib/atnas/maintenance";
  active = "/run/atnas-maintenance";
  webEnabled = config.services.atnas.webui.package != null;
  webScript = pkgs.writeText "maintenance-web.py" (builtins.readFile ../maintenance-web.py);
  webEnvironment = {
    ATNAS_WEBUI_HTTPS_PORT = toString config.services.atnas.webui.port;
    ATNAS_WEBUI_HTTP_PORT = if config.services.atnas.webui.httpPort == null then "disabled" else toString config.services.atnas.webui.httpPort;
    ATNAS_MAINTENANCE_CERT = if config.services.atnas.tls.certFile == null then "" else toString config.services.atnas.tls.certFile;
    ATNAS_MAINTENANCE_KEY = if config.services.atnas.tls.keyFile == null then "" else toString config.services.atnas.tls.keyFile;
    ATNAS_MAINTENANCE_SSH_PORTS = builtins.toJSON (if config.services.openssh.enable then config.services.openssh.ports else []);
    # Interpolation copies the directory into the store and retains its runtime
    # dependency. toString only points at the flake source, which need not be in
    # the booted appliance's closure.
    ATNAS_MAINTENANCE_ASSETS = "${../maintenance-web}";
  };
  command = pkgs.writeShellApplication {
    name = "atnas-maintenance";
    runtimeInputs = [ pkgs.coreutils pkgs.util-linux pkgs.systemd ];
    text = builtins.readFile ../maintenance.sh;
  };
  # Engine-owned mounts, jobs, VMs and exports cannot be restored without the
  # engine. Guard their systemd entry points too, including socket activation.
  consumers = [
    "atnas-engine.service" "atnas-metrics.service" "caddy.service"
    "nfs-server.service" "nfs-mountd.service" "nfs-idmapd.service"
    "samba-smbd.service" "samba-nmbd.service" "samba-winbindd.service"
    "samba-wsdd.service" "samba-dc.service"
    "docker.service" "docker.socket" "docker-prune.service" "docker-prune.timer"
    "containerd.service" "containerd.socket"
    "target.service" "nvmet_tcp.service" "atnas-rest-server.service"
    "libvirtd.service" "libvirtd.socket" "libvirtd-ro.socket" "libvirtd-admin.socket"
    "smartd.service" "atnas-watchdog.service"
  ];
  dataMounts = lib.filter (path: path == "/fs" || lib.hasPrefix "/fs/" path)
    (builtins.attrNames config.fileSystems);
  mountUnits = lib.concatMap (path: [
    "${utils.escapeSystemdPath path}.mount"
    "${utils.escapeSystemdPath path}.automount"
  ]) dataMounts;
  guard = ''
    [Unit]
    ConditionPathExists=!${flag}
    ConditionPathExists=!${active}
  '';
in {
  config = lib.mkIf config.services.atnas.enable {
    environment.systemPackages = [ command ];
    systemd.services.atnas-engine.path = [ command ];

    # Generated drop-ins preserve NixOS's full unit definitions and do not
    # invent services for disabled protocols. Both flags are checked at each
    # start; daemon-reload cannot clear the latched mode after exit is queued.
    systemd.generators.atnas-maintenance = pkgs.writeShellScript "atnas-maintenance-generator" ''
      set -eu
      for unit in ${lib.escapeShellArgs (consumers ++ mountUnits)}; do
        ${pkgs.coreutils}/bin/mkdir -p "$1/$unit.d"
        ${pkgs.coreutils}/bin/cat > "$1/$unit.d/90-atnas-maintenance.conf" <<'EOF'
      ${guard}
      EOF
      done
      for unit in ${lib.escapeShellArgs consumers}; do
        ${pkgs.coreutils}/bin/cat >> "$1/$unit.d/90-atnas-maintenance.conf" <<'EOF'
      Requires=atnas-maintenance-state.service
      After=atnas-maintenance-state.service
      EOF
      done
    '';

    # Latch this boot's mode. Removing the durable flag must not permit storage
    # services to start midway through a repair, even after daemon-reload.
    systemd.services.atnas-maintenance-state = {
      description = "Latch ATNAS storage maintenance mode for this boot";
      wantedBy = [ "sysinit.target" ];
      after = [ "local-fs.target" ];
      before = [ "sysinit.target" ];
      unitConfig.DefaultDependencies = false;
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      script = ''
        if [ -e ${flag} ]; then
          ${pkgs.coreutils}/bin/touch ${active}
        fi
      '';
    };

    # The usual fail-closed firewall relies on the engine to open SSH. In
    # maintenance, open SSH and the existing Tailscale transport independently
    # of the optional landing page, so a web failure cannot take SSH away.
    systemd.services.atnas-maintenance-access = {
      description = "Keep SSH and configured Tailscale available during maintenance";
      wantedBy = [ "multi-user.target" ];
      requires = [ "atnas-maintenance-state.service" "nftables.service" ];
      after = [ "atnas-maintenance-state.service" "nftables.service" "network-online.target" ];
      wants = [ "network-online.target" ] ++ lib.optional config.services.openssh.enable "sshd.service";
      partOf = [ "nftables.service" ];
      unitConfig.ConditionPathExists = active;
      serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
      path = [ pkgs.nftables pkgs.systemd pkgs.jq ];
      script = ''
        ${lib.optionalString config.services.openssh.enable ''
          nft add rule inet atnas input tcp dport '{ ${lib.concatMapStringsSep ", " toString config.services.openssh.ports} }' accept
        ''}
        ${lib.optionalString config.services.atnas.tailscale.enable ''
          if [ -f /var/lib/atnas/tailscale.json ] && jq -e '.enabled == true' /var/lib/atnas/tailscale.json >/dev/null; then
            nft add rule inet atnas input udp dport 41641 accept
            systemctl start atnas-tailscale.service
          fi
        ''}
      '';
    };

    # Root only collects a small, non-secret status snapshot. It does not parse
    # HTTP requests. Public HTTP handling is in a separate unprivileged unit.
    systemd.services.atnas-maintenance-web = lib.mkIf webEnabled {
      description = "ATNAS read-only maintenance readiness page";
      wantedBy = [ "multi-user.target" ];
      requires = [ "atnas-maintenance-state.service" "nftables.service" ];
      after = [ "atnas-maintenance-state.service" "atnas-maintenance-access.service" "nftables.service" ];
      partOf = [ "nftables.service" ];
      unitConfig.ConditionPathExists = active;
      environment = webEnvironment;
      path = [ pkgs.systemd ];
      serviceConfig = {
        Type = "exec";
        Group = "caddy";
        RuntimeDirectory = "atnas-maintenance-web";
        RuntimeDirectoryMode = "0750";
        UMask = "0027";
        ExecStartPre = "+${pkgs.python3}/bin/python3 ${webScript} prepare";
        ExecStart = "${pkgs.python3}/bin/python3 ${webScript} collect";
        ExecStartPost = "+${pkgs.nftables}/bin/nft --file /run/atnas-maintenance-web/web.nft";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" "AF_NETLINK" ];
      };
    };

    systemd.services.atnas-maintenance-http = lib.mkIf webEnabled {
      description = "ATNAS unprivileged maintenance page backend";
      wantedBy = [ "multi-user.target" ];
      requires = [ "atnas-maintenance-web.service" ];
      after = [ "atnas-maintenance-web.service" ];
      partOf = [ "nftables.service" ];
      unitConfig.ConditionPathExists = active;
      environment = webEnvironment;
      serviceConfig = {
        Type = "exec";
        User = "caddy";
        Group = "caddy";
        RuntimeDirectory = "atnas-maintenance-http";
        RuntimeDirectoryMode = "0750";
        ExecStart = "${pkgs.python3}/bin/python3 ${webScript} serve";
        NoNewPrivileges = true;
        CapabilityBoundingSet = "";
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" ];
      };
    };

    # This is NOT caddy.service: no app routes, engine proxy, admin API,
    # DNS-provider environment, or public ACME automation are restored.
    systemd.services.atnas-maintenance-caddy = lib.mkIf webEnabled {
      description = "ATNAS maintenance-only HTTPS listener";
      wantedBy = [ "multi-user.target" ];
      requires = [ "atnas-maintenance-http.service" ];
      after = [ "atnas-maintenance-http.service" ];
      partOf = [ "nftables.service" ];
      unitConfig.ConditionPathExists = active;
      environment.HOME = "/var/lib/atnas-maintenance-caddy";
      serviceConfig = {
        Type = "notify";
        User = "caddy";
        Group = "caddy";
        StateDirectory = "atnas-maintenance-caddy";
        StateDirectoryMode = "0700";
        ExecStart = "${config.services.caddy.package}/bin/caddy run --config /run/atnas-maintenance-web/caddy.json";
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictSUIDSGID = true;
        RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" "AF_INET6" ];
      };
    };

    environment.interactiveShellInit = lib.mkAfter ''
      if [ -e ${active} ]; then
        echo "ATNAS STORAGE MAINTENANCE: data pools and consumers are not started automatically."
        echo "Verify pools are unmounted before repair. Run 'sudo atnas-maintenance exit' to reboot normally."
      fi
    '';
  };
}
