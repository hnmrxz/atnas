import type { Catalog } from './types';

/**
 * Portal and public pages: help, portal, shares, the guest share view.
 *
 * Owned by the pages that an ordinary user — or, for `guest.*`, a completely
 * unauthenticated visitor holding a share link — actually reads. The help page
 * is a glossary, so most of the volume here is explanatory prose: translate it
 * fully, it exists to be understood.
 *
 * Terminology follows the fragments that already ship (snapshot → 快照,
 * subvolume → 子卷, portal → 门户, token → 令牌, share → 共享); protocol and
 * product names (NFS, SMB, iSCSI, NVMe-oF, iSER, RDMA, RoCE, bcachefs, ZFS,
 * NixOS, Docker, ACL, UID, GID, POSIX, TLS, HTTPS, SSH, WebDAV) stay Latin.
 */
export const en: Catalog = {
	// ── help: page chrome ──
	'help.subtitle': 'Storage terms, protocols, and guidance for getting started with ATNAS.',

	// ── help: section titles ──
	'help.section.gettingStarted': 'Getting Started',
	'help.section.sharingProtocols': 'Sharing Protocols',
	'help.section.storageConcepts': 'Storage Concepts',
	'help.section.diskManagement': 'Disk Management',
	'help.section.systemUpdates': 'System & Updates',
	'help.section.appsVirtualization': 'Apps & Virtualization',
	'help.section.networkingServices': 'Networking & Services',
	'help.section.securityAccess': 'Security & Access',
	'help.section.directory': 'Directory (Active Directory)',
	'help.section.backup': 'Backup',
	'help.section.whichProtocol': 'Which Protocol Should I Use?',

	// ── help › getting started ──
	'help.filesystem.term': 'Filesystem',
	'help.filesystem.summary': 'A storage pool built from one or more disks.',
	'help.filesystem.detail':
		'In ATNAS, a filesystem is a bcachefs pool that spans one or more devices. All your data, subvolumes, and shares live inside a filesystem. You need at least one filesystem before you can store anything. Create one under Filesystems.',

	'help.subvolume.term': 'Subvolume',
	'help.subvolume.summary': 'An isolated directory or block device within a filesystem.',
	'help.subvolume.detail':
		'Subvolumes are lightweight divisions of a filesystem. Each subvolume can have its own quota, compression, and tiering settings. There are two types: "filesystem" subvolumes (used for NFS/SMB file shares) and "block" subvolumes (used for iSCSI/NVMe-oF block storage). Think of them like folders with superpowers — they can be snapshotted, quota-limited, and independently managed.',

	'help.share.term': 'Share',
	'help.share.summary': 'A subvolume exported over the network so other machines can access it.',
	'help.share.detail':
		'A share makes a subvolume available to other computers on your network using a protocol like NFS or SMB. Without a share, data in a subvolume is only accessible locally on the NAS.',

	'help.snapshot.term': 'Snapshot',
	'help.snapshot.summary': 'A point-in-time copy of a subvolume.',
	'help.snapshot.detail':
		'Snapshots are instant, space-efficient copies. They don\'t duplicate data — they share blocks with the original and only consume space as data diverges. Useful for backups and rollback.',

	// ── help › sharing protocols ──
	'help.nfs.term': 'NFS',
	'help.nfs.summary': 'Network File System — the standard for Linux and macOS file sharing.',
	'help.nfs.detail':
		'Use NFS when your clients are Linux servers, Kubernetes nodes, or macOS workstations. It\'s fast, low-overhead, and widely supported. Best for: home labs, media servers, container storage, development environments.',

	'help.smb.term': 'SMB',
	'help.smb.summary': 'Server Message Block — the standard for Windows file sharing.',
	'help.smb.detail':
		'Use SMB when your clients are Windows PCs or you need broad compatibility. Also works with macOS and Linux. Supports user authentication. Best for: Windows networks, mixed OS environments, desktop file access.',

	'help.iscsi.term': 'iSCSI',
	'help.iscsi.summary': 'Internet SCSI — presents a block device over the network.',
	'help.iscsi.detail':
		'Use iSCSI when you need raw block storage — the client sees a disk, not files. Common for databases, VMs, and applications that need direct disk access. The client formats and mounts the block device itself. Best for: databases, virtual machines, applications needing consistent low-latency block I/O.',

	'help.nvmeof.term': 'NVMe-oF',
	'help.nvmeof.summary': 'NVMe over Fabrics — high-performance block storage over the network.',
	'help.nvmeof.detail':
		'Like iSCSI but faster — uses the NVMe protocol natively over the network. Requires NVMe-oF support on both ends. Best for: high-performance workloads, low-latency requirements, modern infrastructure.',

	'help.rdma.term': 'RDMA',
	'help.rdma.summary':
		'Remote Direct Memory Access — NICs move data between machines\' memory directly, bypassing most of the CPU and TCP overhead.',
	'help.rdma.detail':
		'With RDMA-capable NICs on both ends, storage traffic skips the kernel\'s TCP path almost entirely: lower latency, higher throughput, less CPU burned per gigabyte. ATNAS supports RDMA transports for its block and file protocols — iSER (iSCSI), NVMe-oF over RDMA, and NFS-RDMA. It\'s a per-box opt-in on the Sharing page and needs an RDMA-capable NIC (RoCE or InfiniBand); everything keeps working over plain TCP without it.',

	'help.roce.term': 'RoCE',
	'help.roce.summary': 'RDMA over Converged Ethernet — RDMA running on ordinary Ethernet gear.',
	'help.roce.detail':
		'RoCEv2 encapsulates all RDMA traffic in UDP port 4791 — the "ports" you see for NVMe/RDMA (4420) or NFS-RDMA (20049) are RDMA connection-manager service IDs, not real IP ports. Practical consequence: firewall source restrictions on RoCE traffic can only filter at the 4791 level, not per service. Works over standard (ideally lossless-configured) Ethernet switches.',

	'help.infiniband.term': 'InfiniBand',
	'help.infiniband.summary':
		'A dedicated high-speed fabric with native RDMA — an alternative to Ethernet, not something that runs on it.',
	'help.infiniband.detail':
		'InfiniBand is its own network technology with its own switches and cabling. Native InfiniBand traffic never traverses the IP firewall at all — no port rules needed or possible. IP-over-InfiniBand (IPoIB) provides a normal IP interface on the same fabric for everything else.',

	'help.iser.term': 'iSER',
	'help.iser.summary':
		'iSCSI Extensions for RDMA — the iSCSI protocol with its data path moved onto RDMA.',
	'help.iser.detail':
		'Same iSCSI targets, LUNs, and ACLs you already configured — but data flows over the RDMA transport instead of TCP. Enable RDMA on the Sharing page and iSER portals become available alongside plain TCP ones. The initiator side needs iSER support too (Linux open-iscsi has it).',

	'help.iscsiPortal.term': 'iSCSI Portal',
	'help.iscsiPortal.summary': 'The address and port an iSCSI target listens on.',
	'help.iscsiPortal.detail':
		'Each iSCSI target accepts connections through one or more portals (IP:port pairs). ATNAS lets you manage portals per target — bind a target to a specific interface or a custom port — and the firewall follows the configured portals automatically, so a portal on a non-default port is reachable without manual rules.',

	'help.timeMachine.term': 'Time Machine',
	'help.timeMachine.summary': 'Turn an SMB share into a macOS Time Machine backup destination.',
	'help.timeMachine.detail':
		'Tick "Time Machine" when creating an SMB share to make it a backup target for macOS. ATNAS applies the Samba vfs_fruit options Time Machine needs and advertises the share over mDNS (_adisk) so it auto-appears in System Settings → Time Machine → Add Backup Disk — no manual mounting. A Time Machine share must be authenticated and writable (not guest, not read-only), so add the one user who will back up. Optionally cap its size, and point it at a quota\'d subvolume as a hard backstop. The share is pinned so Time Machine — not Docker/Samba — thins old backups.',

	'help.guestShare.term': 'Guest Share',
	'help.guestShare.summary':
		'A public link to a file or folder for someone who has no ATNAS account.',
	'help.guestShare.detail':
		'Create one from the Files page (the Share action) to hand a file or whole folder to an outside recipient. The link itself is the credential — only its hash is stored, so it\'s shown once at creation and can\'t be retrieved afterwards. Optional controls: an expiry, a password, and a download limit. Folders download as a streamed ZIP. Recipients land on a no-login page; downloads are always served as attachments (never rendered inline) so shared content can\'t run on the app origin, and any unavailable link (expired, revoked, over its limit) returns the same generic message. Manage and revoke links under Sharing → Guest Shares.',

	// ── help › storage concepts ──
	'help.quota.term': 'Quota',
	'help.quota.summary': 'A size limit on a subvolume.',
	'help.quota.detail':
		'Quotas prevent a subvolume from consuming more than its allocated space. For block subvolumes (iSCSI/NVMe-oF), the quota defines the size of the virtual disk. For filesystem subvolumes (NFS/SMB), it\'s optional — without one, the subvolume can use all available space.',

	'help.replication.term': 'Replication',
	'help.replication.summary': 'Storing multiple copies of data across devices for redundancy.',
	'help.replication.detail':
		'With 2x replication, every block is written to two different disks. If one disk fails, your data is still intact on the other. Higher replication means more safety but uses more space. Also called "mirroring" in traditional RAID terminology.',

	'help.compression.term': 'Compression',
	'help.compression.summary': 'Reducing data size on disk to save space.',
	'help.compression.detail':
		'bcachefs supports transparent compression — data is compressed when written and decompressed when read. Options: lz4 (fast, moderate compression), zstd (good balance), gzip (maximum compression, slower). Compression is per-subvolume and can be changed at any time.',

	'help.tiering.term': 'Tiering',
	'help.tiering.summary': 'Automatically moving data between fast and slow storage.',
	'help.tiering.detail':
		'If your filesystem has both SSDs and HDDs, tiering writes new data to the fast tier (SSD) and moves cold data to the slow tier (HDD) in the background. This gives you SSD performance with HDD capacity. Configured via foreground/background/promote targets.',

	'help.scrub.term': 'Scrub',
	'help.scrub.summary': 'A background check that verifies all data checksums.',
	'help.scrub.detail':
		'Scrubbing reads every block and verifies its checksum to detect silent data corruption (bit rot). If replication is enabled, corrupted copies are automatically repaired from good ones. Run periodically — e.g., monthly.',

	'help.reconcile.term': 'Reconcile',
	'help.reconcile.summary': 'Background rebalancing of data across devices.',
	'help.reconcile.detail':
		'Reconcile moves data between devices to maintain the desired layout — for example, after adding or removing a disk, or after changing tiering targets. It runs automatically when enabled.',

	'help.evacuate.term': 'Evacuate',
	'help.evacuate.summary':
		'Moving all data off a device so it can be removed from the filesystem.',
	'help.evacuate.detail':
		'When you need to replace or decommission a disk, evacuate migrates every block off that device onto other devices in the pool. The device is non-writable during evacuation but stays in the filesystem; once finished it reports as "evacuated" and can be removed. Progress is visible in the Operations page and the sidebar status band. Always evacuate before removing a device — pulling one without evacuating can put the filesystem into degraded mode.',

	'help.fsck.term': 'Fsck',
	'help.fsck.summary': 'A filesystem check that verifies bcachefs metadata is consistent.',
	'help.fsck.detail':
		'Fsck scans the filesystem\'s metadata for structural issues — missing extents, incorrect reference counts, orphaned blocks. ATNAS offers two modes from the Operations page: a safe read-only check (reports issues without touching anything), and a repair pass that rewrites metadata to fix what was found. Run a check after an unclean shutdown or power loss. Unlike scrub (which verifies data checksums at the block level), fsck checks the structural integrity of the filesystem itself.',

	'help.copyGc.term': 'Copy GC',
	'help.copyGc.summary':
		'A background process that reclaims free space by compacting fragmented data.',
	'help.copyGc.detail':
		'Copy GC (copy garbage collection) reads partially-empty data blocks and rewrites their live data into fuller ones so the empties can be freed — the main mechanism for reclaiming space after deletions and overwrites. It runs automatically and most users never need to touch it. Under Operations you can pause it during performance-sensitive workloads. When a "needs_gc" flag appears on the filesystem, a full GC pass can be triggered manually.',

	'help.erasureCoding.term': 'Erasure Coding',
	'help.erasureCoding.summary': 'Parity-based redundancy that uses less space than mirroring.',
	'help.erasureCoding.detail':
		'Instead of storing N full copies, erasure coding stores data plus parity blocks across multiple devices. Roughly: with replicas=2 and EC on, the layout is RAID-5-like (one parity); replicas=3 with EC is RAID-6-like (two parity). Usable capacity scales with (devices − parity) / devices, which is much better than 1/replicas mirroring once you have several disks. Trade-off: rebuilds and small writes are more expensive. Toggle when creating the filesystem.',

	'help.encryption.term': 'Encryption',
	'help.encryption.summary': 'At-rest encryption of every block written to the filesystem.',
	'help.encryption.detail':
		'bcachefs encrypts data and metadata with a key derived from a passphrase you provide at filesystem creation. The passphrase is required to unlock the filesystem at boot. Encryption is set at filesystem creation and cannot be added or removed later — pick it up front if you need it.',

	// ── help › disk management ──
	'help.diskDevice.term': 'Disk / Device',
	'help.diskDevice.summary': 'A physical or virtual storage device (SSD, HDD, NVMe drive).',
	'help.diskDevice.detail':
		'ATNAS discovers all block devices in the system. Before a disk can be used in a filesystem, it may need to be wiped to remove existing partition tables or filesystem signatures.',

	'help.partition.term': 'Partition',
	'help.partition.summary': 'A section of a disk, divided at the hardware level.',
	'help.partition.detail':
		'A single physical disk can be split into multiple partitions, each acting as a separate device. Most NAS setups use whole disks rather than partitions. Partitions are mainly relevant when a disk has an existing OS or data you want to preserve.',

	'help.wipe.term': 'Wipe',
	'help.wipe.summary': 'Erasing signatures and partition tables from a disk.',
	'help.wipe.detail':
		'Wiping removes filesystem signatures and partition tables so bcachefs can use the disk. This is destructive — all existing data on the disk is lost. Required when a disk was previously used by another system or filesystem.',

	'help.durability.term': 'Durability',
	'help.durability.summary': 'How reliable a device is considered for replication purposes.',
	'help.durability.detail':
		'0 = cache only (data is not durable), 1 = normal disk, 2 = hardware RAID or highly reliable storage. bcachefs uses this to decide where to place replicas — it won\'t put two replicas on devices with the same durability group.',

	// ── help › system & updates ──
	'help.nixos.term': 'NixOS',
	'help.nixos.summary': 'The Linux distribution that ATNAS runs on.',
	'help.nixos.detail':
		'NixOS is a declarative operating system — the entire system configuration is defined in code and rebuilt atomically. This means updates are safe and rollback is always possible. You don\'t need to know NixOS to use ATNAS, but it\'s why updates and rollbacks work so reliably.',

	'help.generation.term': 'Generation',
	'help.generation.summary': 'A snapshot of the entire system configuration.',
	'help.generation.detail':
		'Every time ATNAS updates, NixOS creates a new generation — a complete, bootable system state. If an update causes problems, you can roll back to a previous generation from the Update page or the boot menu. Old generations can be garbage-collected to free disk space.',

	'help.firmware.term': 'Firmware',
	'help.firmware.summary': 'Low-level software embedded in hardware devices.',
	'help.firmware.detail':
		'Disk drives, network cards, and motherboards all have firmware. ATNAS can update firmware for supported devices through the fwupd service. Keeping firmware up to date improves stability and security.',

	// ── help › apps & virtualization ──
	'help.vm.term': 'VM (Virtual Machine)',
	'help.vm.summary': 'A full computer emulated in software.',
	'help.vm.detail':
		'VMs run a complete operating system with its own kernel, isolated from the host. Use VMs when you need a different OS (e.g., Windows), full isolation, or software that can\'t run in containers. Requires KVM support in the CPU.',

	'help.app.term': 'App',
	'help.app.summary': 'A self-contained application running in a Docker container.',
	'help.app.detail':
		'ATNAS\'s Apps page lets you deploy and manage Docker containers — pre-packaged applications like media servers, download managers, or home automation. Each app runs isolated from the host system.',

	'help.docker.term': 'Docker',
	'help.docker.summary': 'A container runtime for running isolated applications.',
	'help.docker.detail':
		'Docker packages an application and all its dependencies into a container — a lightweight, portable unit that runs the same everywhere. Containers share the host kernel, making them much lighter than VMs.',

	'help.dockerCompose.term': 'Docker Compose',
	'help.dockerCompose.summary': 'A tool for defining multi-container applications.',
	'help.dockerCompose.detail':
		'Some apps need multiple containers working together (e.g., a web app + database). Docker Compose defines these in a single YAML file, managing networking and dependencies between containers automatically.',

	'help.managedStartup.term': 'Managed Startup (Startup Order)',
	'help.managedStartup.summary':
		'Have ATNAS bring compose stacks up at boot in a set order, with a delay after each.',
	'help.managedStartup.detail':
		'By default Docker starts compose stacks in arbitrary order at boot, per each stack\'s own restart policy. Enroll a stack into managed startup (Apps → Compose Startup Order) and the ATNAS engine owns its boot startup instead: managed stacks come up in the order you choose, with a configurable settle delay after each — handy when a "network" stack must create shared Docker networks before the stacks that depend on them. Managed stacks are pinned to restart: "no" through a generated compose override (your own compose file is left untouched) so Docker doesn\'t race the engine; unenroll a stack and it reverts to its own restart policy. If a stack fails to start, it\'s logged and the sequence continues with the rest.',

	'help.allowUnsafe.term': 'allow_unsafe',
	'help.allowUnsafe.summary':
		'Per-app opt-in for privileged or host-impacting container options.',
	'help.allowUnsafe.detail':
		'ATNAS sandboxes app deploys by default — capabilities, host-path mounts, and other "escape hatch" options are stripped from compose files and rejected on simple installs. Set allow_unsafe on an app when you genuinely need things like privileged mode, host networking, or mounting /var. This is logged and visible on the app list so you remember which apps are running with extra trust.',

	'help.networkBridge.term': 'Network Bridge',
	'help.networkBridge.summary':
		'A virtual L2 switch that lets VMs (and apps) share the host LAN.',
	'help.networkBridge.detail':
		'A bridge ties one or more host interfaces together so guests attached to it appear as ordinary devices on your physical network — they can pull DHCP from your router and be reached directly by IP. Configured under Network → Bridges; VMs select a bridge as their NIC backing instead of the default user-mode networking.',

	'help.ingress.term': 'Ingress',
	'help.ingress.summary':
		'Reverse proxy routing that gives apps a public URL with automatic TLS.',
	'help.ingress.detail':
		'When you install an app, ATNAS can expose it through the Caddy reverse proxy — giving it a hostname or subpath on your ATNAS domain. The Ingress page lists every route Caddy is serving (host matches, path prefixes, catch-all). Routes are managed per-app under the app\'s settings: toggle the subdomain, pick a port, or add custom path rules. All ingress traffic goes through port 443 with TLS handled automatically.',

	// ── help › networking & services ──
	'help.ssh.term': 'SSH',
	'help.ssh.summary': 'Secure Shell — encrypted remote terminal access.',
	'help.ssh.detail':
		'SSH lets you connect to ATNAS\'s command line from another computer. Used for advanced administration, scripting, and debugging. Can be configured with password or key-based authentication.',

	'help.avahi.term': 'Avahi (mDNS)',
	'help.avahi.summary': 'Automatic network discovery — makes ATNAS findable by name.',
	'help.avahi.detail':
		'Avahi broadcasts ATNAS\'s hostname on the local network using mDNS (multicast DNS). This is why you can reach your NAS at nasty.local instead of memorizing an IP address. Works out of the box on macOS and most Linux desktops. Windows may need Bonjour installed.',

	'help.smart.term': 'SMART',
	'help.smart.summary': 'Self-Monitoring, Analysis and Reporting Technology for disks.',
	'help.smart.detail':
		'SMART is built into every modern disk drive. It tracks health indicators like temperature, error counts, and hours of operation. ATNAS monitors SMART data and can alert you when a disk shows signs of failure — often before data loss occurs.',

	'help.terminal.term': 'Terminal',
	'help.terminal.summary': 'A command-line shell running directly on ATNAS.',
	'help.terminal.detail':
		'The built-in terminal gives you a bash shell on the NAS, accessible from the web UI. Useful for running bcachefs commands, inspecting logs, or anything the web UI doesn\'t cover. Commands like nasty-top are available here.',

	'help.caddy.term': 'Caddy',
	'help.caddy.summary':
		'The reverse proxy and TLS terminator running in front of the engine.',
	'help.caddy.detail':
		'Caddy serves the web UI on port 443, terminates HTTPS, and proxies /api/* and /ws/* to the engine on 127.0.0.1:2137. Certificates come from either Let\'s Encrypt (ACME) when you\'ve set a real domain, or from Caddy\'s built-in "internal" CA when you haven\'t — that\'s the self-signed cert you\'ll see on nasty.local and on the box\'s IP addresses. The engine talks to Caddy through its admin API on 127.0.0.1:2019 to push per-app routes and TLS automation policies at runtime, so app installs and TLS settings changes apply without restarting anything. Replaced nginx in 0.0.8. Logs: journalctl -u caddy.',

	'help.acme.term': 'ACME / Let\'s Encrypt',
	'help.acme.summary': 'Automatic TLS certificates for the web UI.',
	'help.acme.detail':
		'ATNAS can request a free, trusted TLS certificate for your hostname from Let\'s Encrypt and renew it automatically. Two challenge types are supported: TLS-ALPN (works when ATNAS is reachable on port 443 from the internet) and DNS-01 (works behind a NAT / on a private network, but needs API credentials for your DNS provider). Issuance is handled by Caddy. Configure under Settings → TLS.',

	'help.tailscale.term': 'Tailscale',
	'help.tailscale.summary': 'Mesh VPN for reaching ATNAS from anywhere.',
	'help.tailscale.detail':
		'Tailscale builds a private network between your devices over WireGuard. Once you connect from ATNAS\'s VPN page, your NAS gets a stable Tailscale IP and a *.ts.net hostname reachable from any of your other Tailscale-enabled machines — phone, laptop, server — without exposing it to the public internet. Useful for offsite backups and remote access. Tailscale package updates are applied atomically from System → Update because native self-updates are unsupported on NixOS.',

	'help.ups.term': 'UPS / NUT',
	'help.ups.summary':
		'Talks to a battery backup so ATNAS can shut down cleanly on power loss.',
	'help.ups.detail':
		'NUT (Network UPS Tools) lets ATNAS read state from a USB- or network-attached UPS. When the UPS reports low battery, ATNAS shuts down gracefully so you don\'t lose data to a hard power-off. Optional — enable it under Services if you have a UPS connected.',

	'help.firewall.term': 'Firewall',
	'help.firewall.summary':
		'A packet filter that controls which traffic reaches ATNAS and its services.',
	'help.firewall.detail':
		'ATNAS uses nftables for firewall rules, managed from the Firewall page. Each service (NFS, SMB, SSH, etc.) lists its port and current rule — open to all, restricted to specific source IPs or networks, or closed. Rules apply to selected interfaces (LAN, VPN) independently. Published ATNAS app ports are allowed automatically; other inbound port forwards are blocked. For a network_mode: host app, independently managed container, virtualized service, or software you run directly on the box, add a custom port rule with optional source and interface restrictions.',

	// ── help › security & access ──
	'help.accessControl.term': 'Access Control',
	'help.accessControl.summary': 'Managing who can log into and administer ATNAS.',
	'help.accessControl.detail':
		'ATNAS supports local user accounts for the web UI and SMB shares. Access control settings let you manage passwords, permissions, and authentication methods.',

	'help.token.term': 'Token',
	'help.token.summary': 'A credential used for API authentication.',
	'help.token.detail':
		'API tokens let external programs (scripts, CSI drivers, automation tools) authenticate with ATNAS without using a username and password. Tokens can be created and revoked from the Access Control page.',

	'help.api.term': 'API',
	'help.api.summary': 'Application Programming Interface — how software talks to ATNAS.',
	'help.api.detail':
		'ATNAS\'s engine exposes JSON-RPC 2.0 over WebSocket at wss://<host>/ws and the same registered methods through REST under /api/v1. Use the atnas_session cookie (or the pre-rebrand nasty_session, which is still accepted) or a Bearer token to authenticate. Interactive REST documentation is available at /api/docs.',

	'help.sso.term': 'SSO / OIDC',
	'help.sso.summary': 'Sign in to ATNAS with an external identity provider.',
	'help.sso.detail':
		'OpenID Connect lets you delegate web UI login to a provider like Authentik, Keycloak, Google, or any OIDC-compliant IdP. Users log in once at the provider and are redirected back. Configure under Access Control → Identity Provider; existing local accounts keep working alongside SSO.',

	'help.auditLog.term': 'Audit Log',
	'help.auditLog.summary': 'Append-only record of every action operators take on the box.',
	'help.auditLog.detail':
		'Lives at /var/lib/nasty/audit.log (mode 0600) and is mirrored to journald with target "audit", so tampering with the file still leaves a trail. Every state-changing RPC the engine accepts is recorded with the username, client IP, method name, and a safelist-filtered parameter summary (secrets like passwords / API tokens / TLS DNS credentials never make it in). Logged in addition to mutations: every login attempt (success and failure), permission denials, terminal / VM-console / log-stream opens, and unsafe app deploys — anything an auditor would want to reconstruct after the fact. Unscoped administrators can read the global history via the audit.list RPC or the Logs page; other users can read their own activity via audit.mine. Rotated by logrotate at 10 MB.',

	'help.webauthn.term': 'WebAuthn / Passkey / Security Key',
	'help.webauthn.summary':
		'A non-password authentication factor — Touch ID, YubiKey, Windows Hello, etc.',
	'help.webauthn.detail':
		'WebAuthn is a browser standard for proving who you are without a password. The "credential" lives on a device you control: a hardware key (YubiKey, Solo 2, Trezor — sometimes called a security key), a platform authenticator (Touch ID on a Mac, Windows Hello on a PC), or a syncable passkey (iCloud Keychain, 1Password, Bitwarden). ATNAS supports them as a third login backend alongside local password and SSO. Each credential is bound to one origin (a hostname like nasty.local) — moving ATNAS to a different hostname silently invalidates registered credentials, and IP-based access can never use them by spec. Register and manage your own under Access Control → Tokens & Keys.',

	'help.tpm2.term': 'TPM2',
	'help.tpm2.summary':
		'A small chip on the motherboard that holds secrets and measurements.',
	'help.tpm2.detail':
		'The Trusted Platform Module v2.0 is a discrete security chip (or firmware-emulated equivalent like Intel PTT, AMD fTPM, swtpm on QEMU) that stores keys in tamper-resistant hardware and can release them only when system state matches what you sealed against. ATNAS uses it to "seal" the bcachefs encryption key so an encrypted filesystem can auto-unlock at boot without the operator typing a passphrase — but only when the box looks the way it did at seal time. Without a TPM2 chip the auto-unlock can\'t work; manual passphrase entry stays as a fallback.',

	'help.pcr.term': 'PCR (Platform Configuration Register)',
	'help.pcr.summary':
		'TPM-internal registers that record what booted, in a way that can\'t be rewound or faked.',
	'help.pcr.detail':
		'PCRs are 24 (or 32) hash values inside the TPM that accumulate measurements during boot. Every component — firmware, bootloader, kernel, initrd, key databases — gets hashed and "extended" into one of these registers. Once a value is extended you can\'t set it back; the only way for a PCR to read a given value is for the boot chain to produce that exact value organically. ATNAS seals encryption keys against specific PCRs: PCR-7 covers the Secure Boot policy (which keys the firmware trusts), so the seal opens only when the firmware is still trusting ATNAS\'s keys. Future work extends to PCR-4 (the bootloader + kernel binaries themselves) so the seal binds the whole boot chain, not just the policy.',

	'help.secureBoot.term': 'Secure Boot',
	'help.secureBoot.summary':
		'Firmware-level signature checking on the bootloader, kernel, and initrd.',
	'help.secureBoot.detail':
		'When Secure Boot is on, the UEFI firmware refuses to launch any boot artifact that isn\'t signed by a key in its trust database. ATNAS\'s SB integration uses lanzaboote to bundle the kernel + initrd + cmdline into a signed PE stub the firmware verifies before handing off control. Enrollment is a one-time per-box ceremony (BIOS Setup Mode → ATNAS\'s platform key gets installed → next reboot enforces). Once enrolled, every kernel and initrd update is auto-signed on rebuild; an attacker booting an unsigned rescue image (memtest, live USB) fails at the firmware stage. SB also strengthens TPM2 sealing — without it PCR-7 is constant across stock NixOS installs, so a sealed key would unseal anywhere. Highly experimental in ATNAS today; see the Hardware page.',

	'help.setupMode.term': 'Setup Mode',
	'help.setupMode.summary':
		'A UEFI firmware state where it accepts new platform keys without an existing signing chain.',
	'help.setupMode.detail':
		'A fresh-from-factory or "PK-cleared" UEFI is in Setup Mode: PK (Platform Key) is empty, and the firmware will accept any key enrolled by the operating system without a higher-trust signature. Once a PK is enrolled the firmware leaves Setup Mode and starts enforcing the full SB chain. ATNAS\'s enrollment ceremony requires the operator to reset firmware to Setup Mode (via BIOS — vendor-specific path documented in the wizard) so that on the next boot, systemd-boot\'s auto-enrollment can install ATNAS\'s keys without needing a Microsoft-signed bridge. After enrollment, firmware exits Setup Mode automatically.',

	'help.measuredUki.term': 'Measured UKI',
	'help.measuredUki.summary': 'A Unified Kernel Image whose load is recorded into a PCR.',
	'help.measuredUki.detail':
		'A UKI bundles the kernel, initrd, and command line into a single PE binary. When the firmware loads it and Secure Boot is on, the firmware records the binary\'s hash into PCR-4 — so a different kernel produces a different PCR-4 reading. lanzaboote produces measured UKIs on every NixOS rebuild; bootctl status reports "Measured UKI: yes" when this is active. This is what lets future work seal keys against PCR-4 to bind the entire boot chain (not just the SB policy in PCR-7).',

	'help.lanzaboote.term': 'lanzaboote',
	'help.lanzaboote.summary': 'The NixOS-native Secure Boot toolchain.',
	'help.lanzaboote.detail':
		'lanzaboote (https://github.com/nix-community/lanzaboote) replaces systemd-boot\'s normal install with a flow that signs every kernel + initrd + UKI for the firmware to verify. ATNAS pins lanzaboote v1.0.0 as a flake input and ships sbctl alongside as the read-only inspector. Pin and key management live entirely inside the ATNAS install — operators don\'t pick a lanzaboote rev (the protocol with sd-stub and the install-hook contract are nasty-test-matrix dependent). See the experimental Secure Boot enrollment wizard on the Hardware page.',

	'help.sbctl.term': 'sbctl',
	'help.sbctl.summary':
		'CLI tool for inspecting Secure Boot state — keys, signatures, enrollment status.',
	'help.sbctl.detail':
		'ATNAS includes sbctl on the system path so operators can inspect SB state by hand (`sbctl status`, `sbctl verify`, `sbctl list-enrolled-keys`). The engine itself uses it as a read-only inspector — signing and key enrollment go through lanzaboote, never direct sbctl writes. Run it from a terminal if you want raw vendor / key-fingerprint data the WebUI doesn\'t surface.',

	// ── help › directory ──
	'help.activeDirectory.term': 'Active Directory (AD)',
	'help.activeDirectory.summary':
		'Centralized logins and groups for a whole network — one place where users, passwords, and machines live.',
	'help.activeDirectory.detail':
		'Instead of managing accounts on every box, machines join a domain and authenticate users against it. ATNAS speaks both sides: it can join an existing domain as a member (Settings → Directory → join), or host a domain itself as the domain controller — replacing a Windows Server or Synology Directory Server. Domain users and groups can then be used in share permissions. AD support is currently experimental — validated continuously in CI, still gathering real-world mileage.',

	'help.domainController.term': 'Domain Controller (DC)',
	'help.domainController.summary':
		'The server that hosts an Active Directory domain — its user database, Kerberos, and DNS.',
	'help.domainController.detail':
		'Host a new domain from Settings → Directory: pick a realm and an Administrator password, and this ATNAS becomes the DC with integrated DNS and Kerberos. Your shares keep working, served by the same box, and you manage domain users, groups, and joined computers from the WebUI. One DC per domain in this version — back the domain up from the same panel (the backup rides your normal backup profiles), and point your clients\' DNS at the ATNAS DC. Windows RSAT works against it for advanced administration (OUs, GPOs, policies). The DC role is experimental — treat domain backups as mandatory, not optional.',

	'help.domainJoin.term': 'Domain Join (Member Mode)',
	'help.domainJoin.summary':
		'Attach ATNAS to an existing domain, so domain users can access its shares.',
	'help.domainJoin.detail':
		'Joining makes ATNAS a member server: it authenticates SMB users against the domain\'s DC instead of local accounts, and domain users/groups become usable in share ACLs. You need domain-admin credentials once, for the join itself — they\'re used over a secure channel and never stored. A box is either a member or a DC, never both.',

	'help.kerberos.term': 'Kerberos',
	'help.kerberos.summary':
		'The authentication protocol behind Active Directory — password-less tickets instead of sending passwords around.',
	'help.kerberos.detail':
		'Clients prove who they are to the domain once and receive time-limited tickets they present to services. Because tickets are time-stamped, clock skew between machines breaks logins — keep NTP working on everything in the domain. ATNAS configures Kerberos automatically on join or provision; you never edit krb5.conf by hand.',

	'help.realm.term': 'Realm',
	'help.realm.summary': 'The domain\'s name, written like DNS — e.g. ad.example.lan.',
	'help.realm.detail':
		'The realm is the identity of the whole domain: it names the Kerberos realm (uppercase, AD.EXAMPLE.LAN) and the DNS zone the domain controller serves. Pick something under a domain you control (or a .lan/.internal name) — it can\'t be changed later without rebuilding the domain.',

	// ── help › backup ──
	'help.backupProfile.term': 'Backup Profile',
	'help.backupProfile.summary': 'A reusable definition of what to back up, where, and how often.',
	'help.backupProfile.detail':
		'A profile bundles a set of source paths (subvolumes or filesystem dirs), a target (local, S3, SFTP, REST, or Backblaze B2), an encryption password, a schedule, and a retention policy. Backups are deduplicated and incremental — only changed blocks travel over the network.',

	'help.retention.term': 'Retention',
	'help.retention.summary': 'How many snapshots to keep, by age class.',
	'help.retention.detail':
		'A retention policy says e.g. "keep the last 7 snapshots, plus 7 daily, 4 weekly, 6 monthly." After every backup, snapshots that don\'t match any class are pruned. Tune this per profile based on how much history you want versus storage cost at the target.',

	'help.restore.term': 'Restore',
	'help.restore.summary': 'Bring data back from a backup — onto the same box, or a brand-new one.',
	'help.restore.detail':
		'Pick a snapshot from a backup profile and restore it to a folder on your storage. Restores merge: existing files are only replaced when you explicitly allow overwriting, and nothing else is deleted. Because backup repositories are self-contained, disaster recovery works the same way — on a fresh ATNAS, add a profile pointing at your existing repository (S3, SFTP, local, …), list its snapshots, and restore.',

	// ── help › which protocol should I use? ──
	'help.faqSmb.term': 'I want to share files with Windows PCs',
	'help.faqSmb.summary': 'Use SMB.',

	'help.faqNfs.term': 'I want to share files with Linux servers or containers',
	'help.faqNfs.summary': 'Use NFS.',

	'help.faqBlock.term': 'I want to serve a virtual disk for a VM or database',
	'help.faqBlock.summary': 'Use iSCSI (compatible) or NVMe-oF (fastest).',

	'help.faqKubernetes.term': 'I want Kubernetes persistent volumes',
	'help.faqKubernetes.summary': 'Use NFS for ReadWriteMany, iSCSI or NVMe-oF for ReadWriteOnce.',

	'help.faqMedia.term': 'I want to stream media (Plex, Jellyfin)',
	'help.faqMedia.summary': 'Use NFS or SMB — either works, NFS has less overhead.',

	'help.faqAd.term': 'I want centralized logins for my machines',
	'help.faqAd.summary':
		'Use Active Directory — join an existing domain, or make ATNAS the domain controller (Settings → Directory).',

	'help.faqTimeMachine.term': 'I want to back up my Mac with Time Machine',
	'help.faqTimeMachine.summary': 'Create an SMB share with Time Machine enabled.',

	'help.faqGuest.term': 'I want to give a file to someone without an ATNAS account',
	'help.faqGuest.summary': 'Create a Guest Share link from the Files page.',

	'help.faqUnsure.term': 'I\'m not sure',
	'help.faqUnsure.summary': 'Start with SMB — it works with everything.',

	// ── portal: the standard-user file portal ──
	'portal.title': 'My Files - ATNAS',
	'portal.filePortal': 'File portal',
	'portal.signedIn': 'Signed in',
	'portal.signOut': 'Sign out',
	'portal.navAria': 'Portal navigation',
	'portal.tab.files': 'Files',
	'portal.tab.activity': 'Activity',
	'portal.tab.account': 'Account',

	'portal.files.kicker': 'Your storage',
	'portal.files.title': 'Shared folders',
	'portal.files.subtitleBrowse': 'Browse and download files available to your account.',
	'portal.files.subtitleChoose': 'Choose a shared folder to get started.',
	'portal.files.loadingAria': 'Loading shared folders',
	'portal.files.loadingFolderAria': 'Loading folder',
	'portal.files.errorRoots': 'Unable to load your shared folders.',
	'portal.files.errorBrowse': 'Unable to open this folder.',
	'portal.files.noFoldersTitle': 'No shared folders',
	'portal.files.noFoldersBody': 'No SMB shares are currently available to your account.',
	'portal.files.openFolder': 'Open shared folder',
	'portal.files.goParentAria': 'Go to parent folder',
	'portal.files.backToFoldersAria': 'Back to shared folders',
	'portal.files.breadcrumbsAria': 'Folder breadcrumbs',
	'portal.files.emptyTitle': 'This folder is empty',
	'portal.files.emptyBody': 'There are no files or folders here.',
	'portal.files.colName': 'Name',
	'portal.files.colSize': 'Size',
	'portal.files.colModified': 'Modified',
	'portal.files.colAction': 'Action',
	'portal.files.downloadAria': 'Download {name}',

	'portal.activity.kicker': 'Audit trail',
	'portal.activity.title': 'My activity',
	'portal.activity.subtitle': 'Recent actions recorded for your account.',
	'portal.activity.refresh': 'Refresh',
	'portal.activity.refreshAria': 'Refresh activity',
	'portal.activity.loadingAria': 'Loading activity',
	'portal.activity.error': 'Unable to load your activity.',
	'portal.activity.emptyTitle': 'No activity yet',
	'portal.activity.emptyBody': 'Actions for your account will appear here.',
	'portal.activity.from': 'From {ip}',

	'portal.account.kicker': 'Profile and security',
	'portal.account.title': 'My account',
	'portal.account.subtitle': 'Review your identity and update your password.',
	'portal.account.identityHeading': 'Signed-in identity',
	'portal.account.username': 'Username',
	'portal.account.filePrincipal': 'File principal',
	'portal.account.loading': 'Loading...',
	'portal.account.notAvailable': 'Not available',
	'portal.account.changePassword': 'Change password',
	'portal.account.passwordHelp': 'Use at least 8 characters.',
	'portal.account.newPassword': 'New password',
	'portal.account.confirmPassword': 'Confirm password',
	'portal.account.changing': 'Changing...',
	'portal.account.errTooShort': 'Password must be at least 8 characters.',
	'portal.account.errMismatch': 'Passwords do not match.',
	'portal.account.errNoIdentity':
		'Your account information is not available. Refresh and try again.',
	'portal.account.passwordChanged': 'Your password has been changed.',
	'portal.account.errChangeFailed': 'Unable to change your password.',

	'portal.identityError': 'Unable to load your account.',
	'portal.unknownDate': 'Unknown',

	// ── shares: the /shares redirect route ──
	'shares.redirecting': 'Redirecting to Sharing → Guest Shares…',

	// ── guest: the public share link, reachable without a login ──
	// Nothing here may name a filesystem, a host path, or an internal
	// identifier: the reader is an unauthenticated guest who was handed a link.
	'guest.title': 'Shared files - ATNAS',
	'guest.loading': 'Loading...',
	'guest.unavailableTitle': 'This share is not available',
	'guest.unavailableBody':
		'The link may have expired, been revoked, or reached its download limit.',
	'guest.sharedWithYou': 'Shared with you',
	'guest.availableUntil': 'Available until {date}',
	'guest.passwordProtected': 'This share is password protected',
	'guest.passwordLabel': 'Share password',
	'guest.passwordPlaceholder': 'Password',
	'guest.unlock': 'Unlock',
	'guest.unlocking': 'Unlocking...',
	'guest.errTooManyAttempts': 'Too many attempts. Please try again later.',
	'guest.errWrongPassword': 'Incorrect password.',
	'guest.errGeneric': 'Something went wrong. Please try again.',
	'guest.errUnlockExpired': 'Your unlock expired. Enter the password again.',
	'guest.errFolderGone': 'This folder is no longer available.',
	'guest.errFolderLoad': 'Could not load this folder. Please try again.',
	'guest.errDownloadGone': 'This download is no longer available.',
	'guest.errDownloadStart': 'Could not start the download. Please try again.',
	'guest.browseHint': 'Browse and download individual files.',
	'guest.itemOne': '{count} shared item',
	'guest.itemMany': '{count} shared items',
	'guest.download': 'Download',
	'guest.downloadAria': 'Download {name}',
	'guest.downloadAll': 'Download all as ZIP',
	'guest.goUpAria': 'Go up',
	'guest.folderPathAria': 'Folder path',
	'guest.sharedItems': 'Shared items',
	'guest.loadingFolder': 'Loading folder...',
	'guest.folderEmpty': 'This folder is empty.',
	'guest.preview': 'Preview',
	'guest.mediaPreviewNote':
		'Media previews are available only on shares without a download limit in this prototype.',
	'guest.poweredBy': 'Powered by ATNAS'
};

export const zhCN: Catalog = {
	// ── help: page chrome ──
	'help.subtitle': 'ATNAS 入门所需的存储术语、协议与指引。',

	// ── help: section titles ──
	'help.section.gettingStarted': '入门',
	'help.section.sharingProtocols': '共享协议',
	'help.section.storageConcepts': '存储概念',
	'help.section.diskManagement': '磁盘管理',
	'help.section.systemUpdates': '系统与更新',
	'help.section.appsVirtualization': '应用与虚拟化',
	'help.section.networkingServices': '网络与服务',
	'help.section.securityAccess': '安全与访问',
	'help.section.directory': '目录服务（Active Directory）',
	'help.section.backup': '备份',
	'help.section.whichProtocol': '我该选哪个协议？',

	// ── help › getting started ──
	'help.filesystem.term': '文件系统',
	'help.filesystem.summary': '由一块或多块磁盘构成的存储池。',
	'help.filesystem.detail':
		'在 ATNAS 中，文件系统是一个跨越一块或多块设备的 bcachefs 存储池。你的全部数据、子卷和共享都位于某个文件系统之内。至少需要一个文件系统才能存储数据。请在「文件系统」页面创建一个。',

	'help.subvolume.term': '子卷',
	'help.subvolume.summary': '文件系统内一个相互隔离的目录或块设备。',
	'help.subvolume.detail':
		'子卷是对文件系统的轻量级划分。每个子卷都可以有独立的配额、压缩和分层设置。共有两种类型：“文件系统”型子卷（用于 NFS/SMB 文件共享）和“块”型子卷（用于 iSCSI/NVMe-oF 块存储）。可以把子卷理解为自带超能力的文件夹 —— 它可以打快照、可以限制配额，也可以独立管理。',

	'help.share.term': '共享',
	'help.share.summary': '通过网络导出、供其他机器访问的子卷。',
	'help.share.detail':
		'共享借助 NFS 或 SMB 之类的协议，让子卷可以被网络中的其他计算机使用。没有共享，子卷中的数据只能在 NAS 本地访问。',

	'help.snapshot.term': '快照',
	'help.snapshot.summary': '子卷在某一时间点上的副本。',
	'help.snapshot.detail':
		'快照是瞬间完成、节省空间的副本。它不会复制数据 —— 而是与原卷共享数据块，只有当两者数据出现差异时才占用空间。适合备份与回滚。',

	// ── help › sharing protocols ──
	'help.nfs.term': 'NFS',
	'help.nfs.summary': '网络文件系统 —— Linux 与 macOS 文件共享的标准协议。',
	'help.nfs.detail':
		'当客户端是 Linux 服务器、Kubernetes 节点或 macOS 工作站时，请使用 NFS。它速度快、开销低、支持范围广。最适合：家用实验室、媒体服务器、容器存储、开发环境。',

	'help.smb.term': 'SMB',
	'help.smb.summary': '服务器消息块 —— Windows 文件共享的标准协议。',
	'help.smb.detail':
		'当客户端是 Windows 电脑，或你需要广泛的兼容性时，请使用 SMB。它同样适用于 macOS 与 Linux，并支持用户认证。最适合：Windows 网络、混合操作系统环境、桌面文件访问。',

	'help.iscsi.term': 'iSCSI',
	'help.iscsi.summary': 'Internet SCSI —— 通过网络呈现块设备。',
	'help.iscsi.detail':
		'当你需要裸块存储时使用 iSCSI —— 客户端看到的是一块磁盘，而不是文件。常见于数据库、虚拟机和需要直接访问磁盘的应用。客户端自行对块设备做格式化并挂载。最适合：数据库、虚拟机、需要稳定低延迟块 I/O 的应用。',

	'help.nvmeof.term': 'NVMe-oF',
	'help.nvmeof.summary': 'NVMe over Fabrics —— 通过网络提供高性能块存储。',
	'help.nvmeof.detail':
		'与 iSCSI 类似，但更快 —— 直接通过网络承载 NVMe 协议。两端都需要支持 NVMe-oF。最适合：高性能负载、低延迟要求、现代基础设施。',

	'help.rdma.term': 'RDMA',
	'help.rdma.summary':
		'远程直接内存访问 —— 网卡在各机器内存之间直接搬运数据，绕过大部分 CPU 与 TCP 开销。',
	'help.rdma.detail':
		'两端都使用支持 RDMA 的网卡时，存储流量几乎完全绕开内核的 TCP 路径：延迟更低、吞吐更高、每 GB 数据消耗的 CPU 更少。ATNAS 的块协议与文件协议都支持 RDMA 传输 —— iSER（iSCSI）、基于 RDMA 的 NVMe-oF，以及 NFS-RDMA。这是「共享」页面上按整机开启的选项，需要支持 RDMA 的网卡（RoCE 或 InfiniBand）；不开启时，一切仍然可以走普通 TCP 照常工作。',

	'help.roce.term': 'RoCE',
	'help.roce.summary': '融合以太网上的 RDMA —— 在普通以太网设备上运行 RDMA。',
	'help.roce.detail':
		'RoCEv2 把所有 RDMA 流量封装在 UDP 端口 4791 中 —— 你在 NVMe/RDMA（4420）或 NFS-RDMA（20049）上看到的“端口”是 RDMA 连接管理器的服务 ID，并非真正的 IP 端口。实际影响是：针对 RoCE 流量的防火墙源地址限制只能在 4791 这一层过滤，无法按服务区分。它可以在标准（最好配置为无损）以太网交换机上工作。',

	'help.infiniband.term': 'InfiniBand',
	'help.infiniband.summary':
		'自带原生 RDMA 的专用高速网络 —— 它是以太网的替代方案，而不是跑在以太网上的技术。',
	'help.infiniband.detail':
		'InfiniBand 是一套独立的网络技术，有自己的交换机和线缆。原生 InfiniBand 流量完全不经过 IP 防火墙 —— 既不需要、也无法添加端口规则。IP-over-InfiniBand（IPoIB）在同一套网络上为其他流量提供普通 IP 接口。',

	'help.iser.term': 'iSER',
	'help.iser.summary': '面向 RDMA 的 iSCSI 扩展 —— 把数据路径搬到 RDMA 上的 iSCSI 协议。',
	'help.iser.detail':
		'目标、LUN 与 ACL 都还是你已经配置好的那套 iSCSI —— 只是数据改走 RDMA 传输，而不再走 TCP。在「共享」页面开启 RDMA 后，iSER 门户就会与普通 TCP 门户一起可用。发起端也需要支持 iSER（Linux 的 open-iscsi 即支持）。',

	'help.iscsiPortal.term': 'iSCSI 门户',
	'help.iscsiPortal.summary': 'iSCSI 目标监听的地址与端口。',
	'help.iscsiPortal.detail':
		'每个 iSCSI 目标通过一个或多个门户（IP:端口 对）接受连接。ATNAS 允许你按目标管理门户 —— 把目标绑定到特定接口或自定义端口 —— 防火墙会自动跟随已配置的门户，因此使用非默认端口的门户无需手工添加规则即可访问。',

	'help.timeMachine.term': 'Time Machine',
	'help.timeMachine.summary': '把一个 SMB 共享变成 macOS Time Machine 的备份目标。',
	'help.timeMachine.detail':
		'创建 SMB 共享时勾选“Time Machine”，它就成了 macOS 的备份目标。ATNAS 会应用 Time Machine 所需的 Samba vfs_fruit 选项，并通过 mDNS（_adisk）广播该共享，因此它会自动出现在「系统设置 → Time Machine → 添加备份磁盘」中 —— 无需手动挂载。Time Machine 共享必须要求认证且可写（不能是访客、不能是只读），所以要添加那位将要备份的用户。可以选择限制它的大小，并把它指向一个设了配额的子卷作为硬性兜底。该共享会被固定住，因此负责精简旧备份的是 Time Machine，而不是 Docker/Samba。',

	'help.guestShare.term': '访客分享',
	'help.guestShare.summary': '指向一个文件或文件夹的公开链接，给没有 ATNAS 账号的人使用。',
	'help.guestShare.detail':
		'在「文件」页面（“共享”操作）创建，把单个文件或整个文件夹交给外部接收者。链接本身就是凭据 —— 系统只保存它的哈希，因此只在创建时显示一次，之后无法再取回。可选控制项包括：有效期、密码和下载次数上限。文件夹会以流式 ZIP 下载。接收者打开的是一个免登录页面；下载始终以附件形式提供（绝不在页面内直接渲染），因此分享的内容无法在应用源上运行；任何不可用的链接（已过期、已撤销、超出次数上限）都返回同一条通用提示。可在「共享 → 访客分享」中管理和撤销链接。',

	// ── help › storage concepts ──
	'help.quota.term': '配额',
	'help.quota.summary': '对子卷的大小限制。',
	'help.quota.detail':
		'配额防止子卷占用超过分配给它的空间。对于块子卷（iSCSI/NVMe-oF），配额定义的就是虚拟磁盘的大小。对于文件系统型子卷（NFS/SMB），配额是可选的 —— 不设配额时，子卷可以使用全部可用空间。',

	'help.replication.term': '副本（Replication）',
	'help.replication.summary': '在多个设备上保存多份数据拷贝，以获得冗余。',
	'help.replication.detail':
		'采用 2 倍副本时，每个数据块都会写入两块不同的磁盘。若其中一块磁盘故障，你的数据在另一块上依然完整。副本数越高越安全，但占用更多空间。传统 RAID 术语中这也称为“镜像”。',

	'help.compression.term': '压缩',
	'help.compression.summary': '缩小数据在磁盘上的体积以节省空间。',
	'help.compression.detail':
		'bcachefs 支持透明压缩 —— 写入时压缩，读取时解压。可选算法：lz4（速度快、压缩率中等）、zstd（综合平衡）、gzip（压缩率最高、速度较慢）。压缩按子卷设置，且可随时更改。',

	'help.tiering.term': '分层存储',
	'help.tiering.summary': '在快慢存储之间自动迁移数据。',
	'help.tiering.detail':
		'如果文件系统中同时有 SSD 和 HDD，分层会把新数据写入快层（SSD），并在后台把冷数据迁移到慢层（HDD）。这样你就同时获得了 SSD 的性能与 HDD 的容量。通过前台/后台/提升目标进行配置。',

	'help.scrub.term': '校验（Scrub）',
	'help.scrub.summary': '后台检查，验证所有数据的校验和。',
	'help.scrub.detail':
		'校验会读取每一个数据块并核对它的校验和，以发现静默数据损坏（位衰减）。如果启用了副本，损坏的副本会自动用完好的副本修复。建议定期执行 —— 例如每月一次。',

	'help.reconcile.term': '重平衡（Reconcile）',
	'help.reconcile.summary': '在设备之间后台重平衡数据。',
	'help.reconcile.detail':
		'重平衡会在设备之间搬运数据，以维持期望的布局 —— 例如在添加或移除磁盘之后，或在更改分层目标之后。启用后它会自动运行。',

	'help.evacuate.term': '数据疏散（Evacuate）',
	'help.evacuate.summary': '把某块设备上的数据全部迁走，以便将它从文件系统中移除。',
	'help.evacuate.detail':
		'当你需要更换或退役一块磁盘时，数据疏散会把该设备上的每个数据块迁移到存储池中的其他设备。疏散期间该设备不可写，但仍留在文件系统中；完成后它会显示为“已疏散”，此时即可移除。进度可在「运维」页面和侧栏状态条中查看。移除设备前务必先疏散 —— 未疏散就直接拔盘可能使文件系统进入降级模式。',

	'help.fsck.term': '文件系统检查（Fsck）',
	'help.fsck.summary': '检查 bcachefs 元数据是否一致的校验。',
	'help.fsck.detail':
		'Fsck 会扫描文件系统的元数据以发现结构性问题 —— 缺失的 extent、错误的引用计数、孤立的块。ATNAS 在「运维」页面提供两种模式：安全的只读检查（只报告问题，不改动任何内容），以及会重写元数据、修复已发现问题的修复流程。在非正常关机或断电之后建议执行一次检查。与校验（在块级别核对数据校验和）不同，fsck 检查的是文件系统本身的结构完整性。',

	'help.copyGc.term': 'Copy GC',
	'help.copyGc.summary': '通过整理碎片化数据来回收可用空间的后台进程。',
	'help.copyGc.detail':
		'Copy GC（写时复制垃圾回收）会读取只填了一部分的数据块，把它们仍然有效的数据重写到更满的数据块中，从而释放出空块 —— 这是删除和覆盖写入之后回收空间的主要机制。它自动运行，绝大多数用户无需干预。在「运维」页面可以在对性能敏感的任务期间暂停它。当文件系统上出现“needs_gc”标记时，可以手动触发一次完整 GC。',

	'help.erasureCoding.term': '纠删码',
	'help.erasureCoding.summary': '基于校验的冗余，比镜像占用更少空间。',
	'help.erasureCoding.detail':
		'纠删码不保存 N 份完整拷贝，而是把数据和校验块分散存放在多块设备上。大致来说：replicas=2 且开启纠删码时，布局类似 RAID-5（一份校验）；replicas=3 且开启纠删码时，布局类似 RAID-6（两份校验）。可用容量按（设备数 − 校验数）/ 设备数 计算，一旦磁盘数量较多，这远好于 1/replicas 的镜像方式。代价是：重建与小文件写入更昂贵。在创建文件系统时选择是否启用。',

	'help.encryption.term': '加密',
	'help.encryption.summary': '对写入文件系统的每个数据块进行静态加密。',
	'help.encryption.detail':
		'bcachefs 使用由你在创建文件系统时提供的口令派生出的密钥，加密数据与元数据。启动时需要该口令才能解锁文件系统。加密只能在创建文件系统时设置，之后无法添加或移除 —— 如果需要，请在创建时就选好。',

	// ── help › disk management ──
	'help.diskDevice.term': '磁盘 / 设备',
	'help.diskDevice.summary': '物理或虚拟的存储设备（SSD、HDD、NVMe 盘）。',
	'help.diskDevice.detail':
		'ATNAS 会发现系统中的所有块设备。磁盘在能用于文件系统之前，可能需要先擦除，以清除已有的分区表或文件系统签名。',

	'help.partition.term': '分区',
	'help.partition.summary': '磁盘上的一段区域，在硬件层面划分。',
	'help.partition.detail':
		'一块物理磁盘可以划分为多个分区，每个分区都相当于一个独立设备。大多数 NAS 部署使用整块磁盘而不是分区。分区主要用于需要保留磁盘上已有操作系统或数据的情况。',

	'help.wipe.term': '擦除',
	'help.wipe.summary': '清除磁盘上的签名与分区表。',
	'help.wipe.detail':
		'擦除会删除文件系统签名和分区表，好让 bcachefs 能使用这块磁盘。这是破坏性操作 —— 磁盘上现有的全部数据都会丢失。当磁盘此前被其他系统或文件系统使用过时需要执行擦除。',

	'help.durability.term': '持久度',
	'help.durability.summary': '用于副本放置时，某块设备被认为有多可靠。',
	'help.durability.detail':
		'0 = 仅作缓存（数据不持久），1 = 普通磁盘，2 = 硬件 RAID 或高度可靠的存储。bcachefs 用它来决定副本放在哪里 —— 它不会把两份副本放在持久度组相同的设备上。',

	// ── help › system & updates ──
	'help.nixos.term': 'NixOS',
	'help.nixos.summary': 'ATNAS 运行所基于的 Linux 发行版。',
	'help.nixos.detail':
		'NixOS 是一个声明式操作系统 —— 整套系统配置都用代码定义，并以原子方式重建。这意味着更新是安全的，回滚永远可行。使用 ATNAS 并不需要懂 NixOS，但更新与回滚之所以如此可靠，正是因为它。',

	'help.generation.term': '系统世代（Generation）',
	'help.generation.summary': '整个系统配置的一份快照。',
	'help.generation.detail':
		'每次 ATNAS 更新时，NixOS 都会创建一个新的系统世代 —— 一个完整、可引导的系统状态。如果某次更新引发问题，你可以在「更新」页面或引导菜单中选择回滚到之前的世代。旧的世代可以被垃圾回收，以释放磁盘空间。',

	'help.firmware.term': '固件',
	'help.firmware.summary': '嵌入在硬件设备中的底层软件。',
	'help.firmware.detail':
		'磁盘、网卡和主板都有固件。ATNAS 可以通过 fwupd 服务更新受支持设备的固件。保持固件为最新可以提升稳定性与安全性。',

	// ── help › apps & virtualization ──
	'help.vm.term': '虚拟机（VM）',
	'help.vm.summary': '在软件中模拟出来的完整计算机。',
	'help.vm.detail':
		'虚拟机运行带有自己内核的完整操作系统，与宿主机相互隔离。当你需要另一种操作系统（例如 Windows）、需要完全隔离，或需要无法在容器中运行的软件时，请使用虚拟机。要求 CPU 支持 KVM。',

	'help.app.term': '应用（App）',
	'help.app.summary': '在 Docker 容器中运行的自包含应用。',
	'help.app.detail':
		'ATNAS 的「应用」页面让你可以部署和管理 Docker 容器 —— 例如媒体服务器、下载工具或家庭自动化这类打包好的应用。每个应用都与宿主机系统隔离运行。',

	'help.docker.term': 'Docker',
	'help.docker.summary': '用于运行隔离应用的容器运行时。',
	'help.docker.detail':
		'Docker 把应用及其全部依赖打包进一个容器 —— 一个轻量、可移植、在任何地方都以同样方式运行的单元。容器共享宿主机内核，因此比虚拟机轻得多。',

	'help.dockerCompose.term': 'Docker Compose',
	'help.dockerCompose.summary': '用于定义多容器应用的工具。',
	'help.dockerCompose.detail':
		'有些应用需要多个容器协同工作（例如 Web 应用 + 数据库）。Docker Compose 用单个 YAML 文件来定义它们，并自动管理容器之间的网络与依赖关系。',

	'help.managedStartup.term': '托管启动（启动顺序）',
	'help.managedStartup.summary':
		'让 ATNAS 在开机时按指定顺序拉起 compose 栈，并在每个栈启动之后留出等待间隔。',
	'help.managedStartup.detail':
		'默认情况下，Docker 在开机时会按各栈自己的重启策略、以任意顺序启动 compose 栈。把某个栈纳入托管启动（「应用 → Compose 启动顺序」）后，它的开机启动就由 ATNAS 引擎接管：托管栈按你选择的顺序依次启动，每个之后有一个可配置的等待延迟 —— 当某个“网络”栈必须先创建共享 Docker 网络、依赖它的栈才能启动时，这非常有用。托管栈会通过生成的 compose 覆盖文件被固定为 restart: "no"（你自己的 compose 文件不会被改动），以免 Docker 与引擎抢着重启；把栈移出托管后，它就恢复自己的重启策略。如果某个栈启动失败，会被记录到日志，其余栈继续按顺序进行。',

	'help.allowUnsafe.term': 'allow_unsafe',
	'help.allowUnsafe.summary': '按应用选择是否允许特权或会影响宿主机的容器选项。',
	'help.allowUnsafe.detail':
		'ATNAS 默认对应用部署做沙箱限制 —— 能力（capabilities）、宿主机路径挂载以及其他“逃生舱”选项会从 compose 文件中被剔除，在普通安装中会被拒绝。当你确实需要特权模式、host 网络或挂载 /var 之类的能力时，可以在该应用上设置 allow_unsafe。此操作会被记录，并在应用列表中可见，以便你记住哪些应用带着额外信任在运行。',

	'help.networkBridge.term': '网络桥接',
	'help.networkBridge.summary': '一种虚拟二层交换机，让虚拟机（和应用）共享宿主机所在局域网。',
	'help.networkBridge.detail':
		'网桥把一块或多块宿主机网卡绑在一起，连接到它的来宾机就会像普通设备那样出现在你的物理网络中 —— 可以向路由器获取 DHCP，也可以直接用 IP 访问。在「网络 → 网桥」中配置；虚拟机可以选择某个网桥作为其网卡后端，而不再使用默认的用户态网络。',

	'help.ingress.term': '反向代理（Ingress）',
	'help.ingress.summary': '为应用提供带自动 TLS 的公开 URL 的反向代理路由。',
	'help.ingress.detail':
		'安装应用时，ATNAS 可以通过 Caddy 反向代理把它暴露出去 —— 在 ATNAS 域名下给它一个主机名或子路径。「反向代理」页面列出了 Caddy 正在提供的每一条路由（主机匹配、路径前缀、兜底规则）。路由按应用在其设置中管理：切换子域名、选择端口，或添加自定义路径规则。所有入口流量都走 443 端口，TLS 自动处理。',

	// ── help › networking & services ──
	'help.ssh.term': 'SSH',
	'help.ssh.summary': 'Secure Shell —— 加密的远程终端访问。',
	'help.ssh.detail':
		'SSH 让你可以从另一台计算机连接到 ATNAS 的命令行，用于高级管理、脚本编写和调试。支持密码认证或密钥认证。',

	'help.avahi.term': 'Avahi（mDNS）',
	'help.avahi.summary': '自动网络发现 —— 让 ATNAS 可以被名称找到。',
	'help.avahi.detail':
		'Avahi 通过 mDNS（多播 DNS）在局域网内广播 ATNAS 的主机名。这就是为什么你可以用 nasty.local 访问 NAS，而不必记住 IP 地址。在 macOS 和大多数 Linux 桌面上开箱即用。Windows 可能需要安装 Bonjour。',

	'help.smart.term': 'SMART',
	'help.smart.summary': '磁盘的自监测、分析与报告技术。',
	'help.smart.detail':
		'SMART 内建于每一块现代磁盘。它会跟踪温度、错误计数、通电时间等健康指标。ATNAS 会监控 SMART 数据，并在磁盘出现故障迹象时提醒你 —— 往往在数据真正丢失之前。',

	'help.terminal.term': '终端',
	'help.terminal.summary': '直接运行在 ATNAS 上的命令行 shell。',
	'help.terminal.detail':
		'内置终端为你在 NAS 上提供一个 bash shell，可从 Web 界面访问。适合执行 bcachefs 命令、查看日志，或处理 Web 界面未覆盖的任何操作。像 nasty-top 这样的命令可以在这里使用。',

	'help.caddy.term': 'Caddy',
	'help.caddy.summary': '运行在引擎之前的反向代理与 TLS 终结者。',
	'help.caddy.detail':
		'Caddy 在 443 端口提供 Web 界面，终结 HTTPS，并把 /api/* 与 /ws/* 代理到 127.0.0.1:2137 上的引擎。证书来自 Let\'s Encrypt（ACME，当你配置了真实域名时），或来自 Caddy 内置的“内部”CA（当你没有配置时）—— 后者就是你在 nasty.local 和本机 IP 地址上看到的自签名证书。引擎通过 127.0.0.1:2019 上的管理 API 与 Caddy 通信，运行时推送按应用的路由与 TLS 自动化策略，因此安装应用和修改 TLS 设置都无需重启任何服务即可生效。0.0.8 版本取代了 nginx。日志：journalctl -u caddy。',

	'help.acme.term': 'ACME / Let\'s Encrypt',
	'help.acme.summary': '为 Web 界面自动签发 TLS 证书。',
	'help.acme.detail':
		'ATNAS 可以向 Let\'s Encrypt 为你的主机名免费申请受信任的 TLS 证书，并自动续期。支持两种质询方式：TLS-ALPN（ATNAS 能从公网访问 443 端口时可用）和 DNS-01（位于 NAT 之后或私有网络时可用，但需要你的 DNS 服务商提供 API 凭据）。签发由 Caddy 完成。在「设置 → TLS」中配置。',

	'help.tailscale.term': 'Tailscale',
	'help.tailscale.summary': '用于随时随地访问 ATNAS 的网状 VPN。',
	'help.tailscale.detail':
		'Tailscale 基于 WireGuard 在你的设备之间构建一张私有网络。从 ATNAS 的「VPN」页面连接后，你的 NAS 会获得一个稳定的 Tailscale IP 和 *.ts.net 主机名，你其他任意启用了 Tailscale 的设备 —— 手机、笔记本、服务器 —— 都能访问它，而无需把它暴露到公网。适合异地备份和远程访问。因为 NixOS 上不支持原生自更新，Tailscale 软件包的更新会在「系统 → 更新」中以原子方式应用。',

	'help.ups.term': 'UPS / NUT',
	'help.ups.summary': '与电池备份通信，让 ATNAS 在断电时能够干净关机。',
	'help.ups.detail':
		'NUT（Network UPS Tools）让 ATNAS 读取通过 USB 或网络连接的 UPS 状态。当 UPS 报告电量不足时，ATNAS 会优雅关机，避免因硬断电而丢数据。这是可选功能 —— 如果你接了 UPS，可在「服务」中启用。',

	'help.firewall.term': '防火墙',
	'help.firewall.summary': '控制哪些流量可以到达 ATNAS 及其服务的包过滤器。',
	'help.firewall.detail':
		'ATNAS 使用 nftables 管理防火墙规则，在「防火墙」页面操作。每个服务（NFS、SMB、SSH 等）都会列出自己的端口和当前规则 —— 对所有人开放、限制为特定来源 IP 或网段，或关闭。规则按所选接口（LAN、VPN）独立生效。已发布的 ATNAS 应用端口会自动放行；其他入站端口转发会被阻断。对于 network_mode: host 的应用、独立管理的容器、虚拟化服务，或直接跑在主机上的软件，请添加自定义端口规则，并可选地限制来源与接口。',

	// ── help › security & access ──
	'help.accessControl.term': '访问控制',
	'help.accessControl.summary': '管理谁可以登录并管理 ATNAS。',
	'help.accessControl.detail':
		'ATNAS 为 Web 界面和 SMB 共享提供本地用户账号。访问控制设置让你管理密码、权限和认证方式。',

	'help.token.term': '令牌（Token）',
	'help.token.summary': '用于 API 认证的凭据。',
	'help.token.detail':
		'API 令牌让外部程序（脚本、CSI 驱动、自动化工具）无需用户名和密码即可与 ATNAS 认证。可以在「访问控制」页面创建和撤销令牌。',

	'help.api.term': 'API',
	'help.api.summary': '应用程序编程接口 —— 软件与 ATNAS 通信的方式。',
	'help.api.detail':
		'ATNAS 引擎在 wss://<host>/ws 上通过 WebSocket 提供 JSON-RPC 2.0，并在 /api/v1 下以 REST 形式提供同一批已注册方法。使用 atnas_session Cookie（仍接受旧名 nasty_session）或 Bearer 令牌认证。交互式 REST 文档位于 /api/docs。',

	'help.sso.term': 'SSO / OIDC',
	'help.sso.summary': '使用外部身份提供方登录 ATNAS。',
	'help.sso.detail':
		'OpenID Connect 让你把 Web 界面登录委托给 Authentik、Keycloak、Google 或任何兼容 OIDC 的身份提供方。用户在提供方登录一次后即被重定向回来。在「访问控制 → 身份提供方」中配置；已有的本地账号可以与 SSO 并存继续使用。',

	'help.auditLog.term': '审计日志',
	'help.auditLog.summary': '以仅追加方式记录运维人员在这台机器上的每一个动作。',
	'help.auditLog.detail':
		'审计日志位于 /var/lib/nasty/audit.log（权限 0600），并镜像到 journald 的 "audit" target，因此即使有人篡改文件，也仍会留下痕迹。引擎接受的每一个改变状态的 RPC 都会记录用户名、客户端 IP、方法名，以及经过安全清单过滤的参数摘要（密码 / API 令牌 / TLS DNS 凭据之类的机密永远不会被记录）。除变更操作外，还会记录：每一次登录尝试（成功与失败）、权限拒绝、终端 / 虚拟机控制台 / 日志流的打开，以及不安全的应用部署 —— 凡是审计人员事后想要还原的内容都会记录。不受范围限制的管理员可以通过 audit.list RPC 或「日志」页面查看全局历史；其他用户可以通过 audit.mine 查看自己的活动。日志由 logrotate 在 10 MB 时轮转。',

	'help.webauthn.term': 'WebAuthn / Passkey / 安全密钥',
	'help.webauthn.summary': '非密码的认证因子 —— Touch ID、YubiKey、Windows Hello 等。',
	'help.webauthn.detail':
		'WebAuthn 是一个浏览器标准，用于在不使用密码的情况下证明你的身份。“凭据”保存在你自己掌控的设备上：硬件密钥（YubiKey、Solo 2、Trezor —— 有时称为安全密钥）、平台内置认证器（Mac 上的 Touch ID、PC 上的 Windows Hello），或可同步的 passkey（iCloud 钥匙串、1Password、Bitwarden）。ATNAS 把它们作为第三种登录后端，与本地密码和 SSO 并存。每个凭据都绑定一个源（例如 nasty.local 这样的主机名）—— 把 ATNAS 换到别的主机名会使已注册的凭据静默失效，而按规范，基于 IP 的访问永远无法使用它们。在「访问控制 → 令牌与密钥」中注册和管理你自己的凭据。',

	'help.tpm2.term': 'TPM2',
	'help.tpm2.summary': '主板上的一颗小芯片，用于保存密钥和度量值。',
	'help.tpm2.detail':
		'可信平台模块 v2.0 是一颗独立的安全芯片（也可以是固件模拟的等价物，如 Intel PTT、AMD fTPM、QEMU 上的 swtpm），它把密钥保存在防篡改硬件中，并且只有当系统状态与你封装时一致才会释放密钥。ATNAS 用它来“封装”bcachefs 加密密钥，使加密文件系统在开机时无需运维人员输入口令即可自动解锁 —— 但仅当机器状态与封装时一致才行。没有 TPM2 芯片，自动解锁无法工作；手动输入口令仍是兜底方案。',

	'help.pcr.term': 'PCR（平台配置寄存器）',
	'help.pcr.summary': 'TPM 内部的寄存器，以不可回退、不可伪造的方式记录引导了什么。',
	'help.pcr.detail':
		'PCR 是 TPM 内部的 24（或 32）个哈希值，在启动过程中累积度量。每个组件 —— 固件、引导加载程序、内核、initrd、密钥数据库 —— 都会被哈希并“扩展”进其中一个寄存器。一旦某个值被扩展进去就无法再设回原值；要让某个 PCR 读到特定值，唯一的办法就是引导链自然产生出这个确切的值。ATNAS 把加密密钥封装到指定 PCR 上：PCR-7 覆盖安全启动策略（固件信任哪些密钥），因此只有当固件仍然信任 ATNAS 的密钥时封装才会打开。后续工作将扩展到 PCR-4（引导加载程序 + 内核二进制本身），使封装绑定整条引导链，而不仅是策略。',

	'help.secureBoot.term': '安全启动（Secure Boot）',
	'help.secureBoot.summary': '固件层面的签名校验，作用于引导加载程序、内核与 initrd。',
	'help.secureBoot.detail':
		'开启安全启动后，UEFI 固件会拒绝启动任何未由其信任数据库中的密钥签名的引导产物。ATNAS 的安全启动集成使用 lanzaboote，把内核 + initrd + 命令行打包成一个已签名的 PE stub，由固件在移交控制权之前校验。注册是一次性的整机仪式（BIOS 进入 Setup Mode → 安装 ATNAS 的平台密钥 → 下次重启开始强制执行）。注册完成后，每次重建时内核与 initrd 的更新都会自动签名；攻击者若试图引导未签名的救援镜像（memtest、live USB），会在固件阶段失败。安全启动还会强化 TPM2 封装 —— 否则在标准 NixOS 安装上 PCR-7 是常量，封装过的密钥在任何地方都能解封。目前在 ATNAS 中高度实验性；参见「硬件」页面。',

	'help.setupMode.term': 'Setup Mode',
	'help.setupMode.summary': 'UEFI 固件的一种状态：在没有既有签名链的情况下接受新的平台密钥。',
	'help.setupMode.detail':
		'出厂新机或“已清除 PK”的 UEFI 处于 Setup Mode：PK（平台密钥）为空，固件会接受操作系统注册的任何密钥，而不要求更高信任级别的签名。一旦注册了 PK，固件就离开 Setup Mode，开始强制执行完整的安全启动链。ATNAS 的注册仪式要求运维人员先把固件重置为 Setup Mode（通过 BIOS —— 厂商相关的路径在向导中有说明），以便下次引导时 systemd-boot 的自动注册可以安装 ATNAS 的密钥，而不需要微软签名的中间桥。注册完成后，固件会自动退出 Setup Mode。',

	'help.measuredUki.term': '已度量的 UKI',
	'help.measuredUki.summary': '加载过程会被记入 PCR 的统一内核镜像（UKI）。',
	'help.measuredUki.detail':
		'UKI 把内核、initrd 和命令行打包成单个 PE 二进制。固件加载它且安全启动开启时，会把该二进制的哈希记入 PCR-4 —— 因此不同的内核会产生不同的 PCR-4 读数。lanzaboote 在每次 NixOS 重建时生成已度量的 UKI；启用后 bootctl status 会报告 "Measured UKI: yes"。后续工作正是借助它把密钥封装到 PCR-4 上，从而绑定整条引导链（而不只是 PCR-7 里的安全启动策略）。',

	'help.lanzaboote.term': 'lanzaboote',
	'help.lanzaboote.summary': 'NixOS 原生的安全启动工具链。',
	'help.lanzaboote.detail':
		'lanzaboote（https://github.com/nix-community/lanzaboote）用一套签名流程取代 systemd-boot 的常规安装方式 —— 它会为每个内核 + initrd + UKI 签名，供固件校验。ATNAS 把 lanzaboote v1.0.0 固定为 flake 输入，并同时附带 sbctl 作为只读检查器。固定的版本与密钥管理完全在 ATNAS 安装内部完成 —— 运维人员不需要挑选 lanzaboote 版本（与 sd-stub 的协议以及安装钩子契约都依赖 nasty 测试矩阵）。参见「硬件」页面上实验性的安全启动注册向导。',

	'help.sbctl.term': 'sbctl',
	'help.sbctl.summary': '用于检查安全启动状态的命令行工具 —— 密钥、签名、注册状态。',
	'help.sbctl.detail':
		'ATNAS 在系统路径中包含 sbctl，运维人员可以手工检查安全启动状态（`sbctl status`、`sbctl verify`、`sbctl list-enrolled-keys`）。引擎自身只把它当作只读检查器使用 —— 签名与密钥注册一律经 lanzaboote 完成，从不直接写 sbctl。如果你需要 Web 界面没有暴露的原始厂商 / 密钥指纹数据，可以在终端里运行它。',

	// ── help › directory ──
	'help.activeDirectory.term': 'Active Directory（AD）',
	'help.activeDirectory.summary':
		'面向整个网络的集中式登录与用户组 —— 用户、密码和机器都在同一个地方。',
	'help.activeDirectory.detail':
		'不必在每台机器上分别管理账号，机器加入域并针对域认证用户即可。ATNAS 两种角色都支持：既可以作为成员加入已有域（「设置 → 目录服务 → 加入」），也可以自己作为域控制器承载一个域 —— 取代 Windows Server 或 Synology Directory Server。之后域用户和用户组即可用于共享权限。AD 支持目前是实验性的 —— CI 中持续验证，仍在积累真实环境经验。',

	'help.domainController.term': '域控制器（DC）',
	'help.domainController.summary':
		'承载 Active Directory 域的服务器 —— 它的用户数据库、Kerberos 与 DNS。',
	'help.domainController.detail':
		'在「设置 → 目录服务」中新建一个域：选一个 realm 和一个 Administrator 密码，这台 ATNAS 就成为带集成 DNS 与 Kerberos 的域控制器。你的共享照常工作，仍由同一台机器提供，你可以在 Web 界面中管理域用户、用户组和已加入的计算机。本版本每个域只有一个域控制器 —— 请在同一个面板里备份域（备份会走你日常的备份配置），并把客户端的 DNS 指向 ATNAS 域控制器。Windows RSAT 可以连上它做高级管理（OU、GPO、策略）。域控制器角色是实验性的 —— 请把域备份视为必须项，而不是可选项。',

	'help.domainJoin.term': '加入域（成员模式）',
	'help.domainJoin.summary': '把 ATNAS 接入已有域，使域用户能够访问它的共享。',
	'help.domainJoin.detail':
		'加入域后 ATNAS 成为成员服务器：它针对域的域控制器认证 SMB 用户，而不再使用本地账号，域用户/用户组也可以在共享 ACL 中使用。加入过程需要一次性提供域管理员凭据 —— 它们通过安全通道使用，绝不会被保存。一台机器要么是成员，要么是域控制器，不能兼具两者。',

	'help.kerberos.term': 'Kerberos',
	'help.kerberos.summary':
		'Active Directory 背后的认证协议 —— 用免密票据取代到处传输密码。',
	'help.kerberos.detail':
		'客户端向域证明一次身份，随后获得有时效的票据，并在访问服务时出示。因为票据带时间戳，机器之间的时钟偏差会破坏登录 —— 请确保域内所有机器的 NTP 正常工作。ATNAS 在加入域或创建域时自动配置 Kerberos；你永远不需要手工编辑 krb5.conf。',

	'help.realm.term': 'Realm',
	'help.realm.summary': '域的名称，写法类似 DNS —— 例如 ad.example.lan。',
	'help.realm.detail':
		'Realm 是整个域的身份标识：它既是 Kerberos 域的名字（大写，AD.EXAMPLE.LAN），也是域控制器所服务的 DNS 区域。请选择你掌控的域名之下的名字（或 .lan/.internal 之类的名字）—— 之后若不重建域，它无法更改。',

	// ── help › backup ──
	'help.backupProfile.term': '备份配置',
	'help.backupProfile.summary': '对“备份什么、备份到哪里、多久一次”的可复用定义。',
	'help.backupProfile.detail':
		'一个配置打包了一组源路径（子卷或文件系统目录）、一个目标（本地、S3、SFTP、REST 或 Backblaze B2）、加密密码、计划任务和保留策略。备份会去重且是增量的 —— 只有发生变化的块才通过网络传输。',

	'help.retention.term': '保留策略',
	'help.retention.summary': '按时间档位决定保留多少份快照。',
	'help.retention.detail':
		'保留策略例如“保留最近 7 份快照，外加 7 份每日、4 份每周、6 份每月”。每次备份之后，不符合任何档位的快照会被清理。请按配置逐个调整，权衡你想要的历史深度与目标端的存储成本。',

	'help.restore.term': '恢复',
	'help.restore.summary': '从备份中取回数据 —— 可以恢复到同一台机器，也可以恢复到全新机器。',
	'help.restore.detail':
		'从某个备份配置中挑一份快照，把它恢复到存储上的某个文件夹。恢复是合并式的：只有在你明确允许覆盖时，已存在的文件才会被替换，其他内容不会被删除。由于备份仓库是自包含的，灾难恢复走的是同一套流程 —— 在一台全新的 ATNAS 上，添加一个指向你既有仓库（S3、SFTP、本地、…）的配置，列出它的快照，然后恢复即可。',

	// ── help › which protocol should I use? ──
	'help.faqSmb.term': '我想和 Windows 电脑共享文件',
	'help.faqSmb.summary': '使用 SMB。',

	'help.faqNfs.term': '我想和 Linux 服务器或容器共享文件',
	'help.faqNfs.summary': '使用 NFS。',

	'help.faqBlock.term': '我想为虚拟机或数据库提供一块虚拟磁盘',
	'help.faqBlock.summary': '使用 iSCSI（兼容性好）或 NVMe-oF（最快）。',

	'help.faqKubernetes.term': '我想要 Kubernetes 持久卷',
	'help.faqKubernetes.summary': 'ReadWriteMany 用 NFS，ReadWriteOnce 用 iSCSI 或 NVMe-oF。',

	'help.faqMedia.term': '我想串流媒体（Plex、Jellyfin）',
	'help.faqMedia.summary': 'NFS 或 SMB 都可以 —— 两者都能用，NFS 开销更低。',

	'help.faqAd.term': '我想让我的机器集中登录',
	'help.faqAd.summary':
		'使用 Active Directory —— 加入已有域，或让 ATNAS 充当域控制器（「设置 → 目录服务」）。',

	'help.faqTimeMachine.term': '我想用 Time Machine 备份我的 Mac',
	'help.faqTimeMachine.summary': '创建一个启用 Time Machine 的 SMB 共享。',

	'help.faqGuest.term': '我想把一个文件交给没有 ATNAS 账号的人',
	'help.faqGuest.summary': '在「文件」页面创建一个访客分享链接。',

	'help.faqUnsure.term': '我不确定',
	'help.faqUnsure.summary': '先从 SMB 开始 —— 它和什么都能配合。',

	// ── portal: the standard-user file portal ──
	'portal.title': '我的文件 - ATNAS',
	'portal.filePortal': '文件门户',
	'portal.signedIn': '已登录',
	'portal.signOut': '退出登录',
	'portal.navAria': '门户导航',
	'portal.tab.files': '文件',
	'portal.tab.activity': '活动',
	'portal.tab.account': '账号',

	'portal.files.kicker': '你的存储',
	'portal.files.title': '共享文件夹',
	'portal.files.subtitleBrowse': '浏览并下载你账号可访问的文件。',
	'portal.files.subtitleChoose': '选择一个共享文件夹开始。',
	'portal.files.loadingAria': '正在加载共享文件夹',
	'portal.files.loadingFolderAria': '正在加载文件夹',
	'portal.files.errorRoots': '无法加载你的共享文件夹。',
	'portal.files.errorBrowse': '无法打开此文件夹。',
	'portal.files.noFoldersTitle': '没有共享文件夹',
	'portal.files.noFoldersBody': '当前没有你的账号可用的 SMB 共享。',
	'portal.files.openFolder': '打开共享文件夹',
	'portal.files.goParentAria': '前往上一级文件夹',
	'portal.files.backToFoldersAria': '返回共享文件夹列表',
	'portal.files.breadcrumbsAria': '文件夹路径导航',
	'portal.files.emptyTitle': '此文件夹为空',
	'portal.files.emptyBody': '这里没有文件或文件夹。',
	'portal.files.colName': '名称',
	'portal.files.colSize': '大小',
	'portal.files.colModified': '修改时间',
	'portal.files.colAction': '操作',
	'portal.files.downloadAria': '下载 {name}',

	'portal.activity.kicker': '审计记录',
	'portal.activity.title': '我的活动',
	'portal.activity.subtitle': '记录在你账号下的近期操作。',
	'portal.activity.refresh': '刷新',
	'portal.activity.refreshAria': '刷新活动记录',
	'portal.activity.loadingAria': '正在加载活动记录',
	'portal.activity.error': '无法加载你的活动记录。',
	'portal.activity.emptyTitle': '还没有活动记录',
	'portal.activity.emptyBody': '你账号下的操作会显示在这里。',
	'portal.activity.from': '来自 {ip}',

	'portal.account.kicker': '资料与安全',
	'portal.account.title': '我的账号',
	'portal.account.subtitle': '查看你的身份信息并更新密码。',
	'portal.account.identityHeading': '当前登录身份',
	'portal.account.username': '用户名',
	'portal.account.filePrincipal': '文件主体',
	'portal.account.loading': '正在加载…',
	'portal.account.notAvailable': '不可用',
	'portal.account.changePassword': '修改密码',
	'portal.account.passwordHelp': '至少使用 8 个字符。',
	'portal.account.newPassword': '新密码',
	'portal.account.confirmPassword': '确认新密码',
	'portal.account.changing': '正在修改…',
	'portal.account.errTooShort': '密码至少需要 8 个字符。',
	'portal.account.errMismatch': '两次输入的密码不一致。',
	'portal.account.errNoIdentity': '你的账号信息不可用。请刷新后重试。',
	'portal.account.passwordChanged': '密码已修改。',
	'portal.account.errChangeFailed': '无法修改你的密码。',

	'portal.identityError': '无法加载你的账号。',
	'portal.unknownDate': '未知',

	// ── shares: the /shares redirect route ──
	'shares.redirecting': '正在跳转到共享 → 访客分享…',

	// ── guest: the public share link, reachable without a login ──
	'guest.title': '共享文件 - ATNAS',
	'guest.loading': '正在加载…',
	'guest.unavailableTitle': '此分享不可用',
	'guest.unavailableBody': '链接可能已过期、已被撤销，或已达到下载次数上限。',
	'guest.sharedWithYou': '分享给你',
	'guest.availableUntil': '有效期至 {date}',
	'guest.passwordProtected': '此分享受密码保护',
	'guest.passwordLabel': '分享密码',
	'guest.passwordPlaceholder': '密码',
	'guest.unlock': '解锁',
	'guest.unlocking': '正在解锁…',
	'guest.errTooManyAttempts': '尝试次数过多，请稍后再试。',
	'guest.errWrongPassword': '密码不正确。',
	'guest.errGeneric': '出了点问题，请重试。',
	'guest.errUnlockExpired': '解锁已过期，请重新输入密码。',
	'guest.errFolderGone': '此文件夹已不可用。',
	'guest.errFolderLoad': '无法加载此文件夹，请重试。',
	'guest.errDownloadGone': '此下载已不可用。',
	'guest.errDownloadStart': '无法开始下载，请重试。',
	'guest.browseHint': '可浏览并逐个下载文件。',
	'guest.itemOne': '{count} 个分享项',
	'guest.itemMany': '{count} 个分享项',
	'guest.download': '下载',
	'guest.downloadAria': '下载 {name}',
	'guest.downloadAll': '全部下载为 ZIP',
	'guest.goUpAria': '上一级',
	'guest.folderPathAria': '文件夹路径',
	'guest.sharedItems': '分享内容',
	'guest.loadingFolder': '正在加载文件夹…',
	'guest.folderEmpty': '此文件夹为空。',
	'guest.preview': '预览',
	'guest.mediaPreviewNote': '在当前原型中，只有不限制下载次数的分享才能使用媒体预览。',
	'guest.poweredBy': '由 ATNAS 提供支持'
};
