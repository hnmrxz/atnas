import type { Catalog } from './types';

/**
 * Hardware-facing pages: hardware, UPS, services, update, logs.
 *
 * Each page owns a key prefix (`hardware.*`, `ups.*`, `services.*`,
 * `update.*`, `logs.*`). Sections are separate objects spread once at the
 * bottom, so one page's wording can be revised without touching another's
 * block, and an English key cannot land without its Chinese counterpart.
 *
 * Deliberately NOT translated here (they are data, not UI copy):
 * - engine-returned text (hypervisor names, blocker reasons, firmware
 *   descriptions, log lines, service `display_name`, NUT status flags);
 * - identifiers sent to the backend (NUT driver names, unit ids, channel
 *   names, `vendor:device` ids, flake input names, generation numbers);
 * - Latin technical terms (CPU, RAM, DIMM, PCIe, IOMMU, SR-IOV, ACPI, TPM,
 *   UEFI, Secure Boot, UPS, NUT, USB, HID, ECC, systemd, journald, kernel,
 *   dmesg, NUMA, firmware, °C, RPM, ...). Words around them are translated.
 */

// ── hardware ─────────────────────────────────────────────────────────────────
const enHardware: Catalog = {
	'hardware.subtitle':
		'Hardware overview and IOMMU groupings. Devices in the same IOMMU group must be passed through together.',
	'hardware.loading': 'Loading…',
	'hardware.denied': 'Your account cannot change hardware passthrough.',
	'hardware.unknown': 'Unknown',
	'hardware.unknownState': 'Unknown',

	'hardware.cardSystem': 'System',
	'hardware.cardMemory': 'Memory',
	'hardware.coreOne': '{count} core',
	'hardware.coreMany': '{count} cores',
	'hardware.threadOne': '{count} thread',
	'hardware.threadMany': '{count} threads',
	'hardware.slotsPopulated': '{used} of {total} slots populated',
	'hardware.deviceOne': '{count} device',
	'hardware.deviceMany': '{count} devices',
	'hardware.unbound': 'unbound',

	// ── TPM card ──
	'hardware.tpmNotPresent': 'Not present',
	'hardware.tpmAbsentHelp':
		"Either no TPM chip is installed, the chip is disabled in firmware (BIOS fTPM / PTT toggle), or the kernel driver isn't loaded.",
	'hardware.tpmVersionUnknown': 'TPM (version unknown)',
	'hardware.tpmReady': 'ready',
	'hardware.tpmNoRm': 'no /dev/tpmrm0',
	'hardware.tpmIncompatible': 'incompatible (need 2.0)',

	// ── Secure Boot card ──
	'hardware.sbEnabled': 'Enabled',
	'hardware.sbEnforcing': 'enforcing',
	'hardware.sbSetupMode': 'Firmware in setup mode — accepts unsigned key enrollment.',
	'hardware.sbMeasuredUki': 'Measured UKI · kernel and initrd measured into the PCR chain.',
	'hardware.sbUnsupported': 'Unsupported',
	'hardware.sbLacksSb': 'firmware lacks SB',
	'hardware.sbUnsupportedHelp':
		"This UEFI build doesn't support Secure Boot (common on default QEMU OVMF). Nothing to enable in firmware — TPM PCR-7 sealing still works, just without the measured-boot reinforcement.",
	'hardware.sbDisabled': 'Disabled',
	'hardware.sbNotEnforcing': 'not enforcing',
	'hardware.sbDisabledHelp':
		'TPM PCR-7 sealing still works but is significantly weaker without a measured boot chain.',
	'hardware.sbChecking': 'Checking readiness…',
	'hardware.sbReadyShort': 'Ready to enable — see checklist below.',
	'hardware.sbNotReadyShort': 'Not ready — see checklist below.',
	'hardware.sbNoStatus': 'No status reported.',

	// ── VM guest tools card ──
	'hardware.guestTitle': 'VM guest tools',
	'hardware.guestDetected': 'Detected hypervisor:',
	'hardware.guestEnabling': 'Guest tools enabling — building system…',
	'hardware.guestDisabling': 'Guest tools disabling — building system…',
	'hardware.guestActive': 'Active',
	'hardware.guestKvmActive':
		'QEMU guest agent runs automatically under KVM/Proxmox — graceful shutdown, time sync and guest IP reporting are already on. No action needed.',
	'hardware.guestNoIp1':
		'Not seeing the guest IP on your hypervisor? Enable the guest-agent option in its VM settings (Proxmox:',
	'hardware.guestNoIp2':
		") and power-cycle the VM — the host only opens the agent channel once that's on.",
	'hardware.guestVmware1': 'Enables',
	'hardware.guestVmware2':
		' so vCenter/ESXi can gracefully shut the guest down (clean stop + unmount), sync time, and report the guest IP. Downloaded on enable and applied with a system rebuild — no reboot.',
	'hardware.guestHyperv':
		'Enables Hyper-V integration services (graceful shutdown, time sync, heartbeat). Applied with a system rebuild.',
	'hardware.guestGeneric':
		'Enables the VMware and Hyper-V integrations. They self-gate on the running hypervisor, so only the matching one activates. Applied with a system rebuild.',
	'hardware.enable': 'Enable',
	'hardware.disable': 'Disable',
	'hardware.enabledBadge': 'Enabled',
	'hardware.building': 'Building…',
	'hardware.rebuilding': 'Rebuilding…',
	'hardware.rebuildFailed': 'Last rebuild failed — see log below.',

	// ── Secure Boot readiness card ──
	'hardware.sbReadinessTitle': 'Secure Boot · readiness',
	'hardware.sbAllChecksPass': 'All checks pass',
	'hardware.sbNotReady': 'Not ready',
	'hardware.sbBlocker': 'Blocker:',
	'hardware.sbCheckUefi': 'UEFI boot',
	'hardware.sbCheckFirmware': 'Firmware supports Secure Boot',
	'hardware.sbCheckOff': 'Secure Boot currently off (ready to enable)',
	'hardware.sbCheckTpm2': 'TPM2 available',
	'hardware.sbCheckEsp': 'ESP headroom',
	'hardware.sbEspDetail': '{free} free · {required} required',
	'hardware.sbEspNoMount': '/boot not a separate mount',
	'hardware.sbCheckWrapper': 'Wrapper flake declares lanzaboote input',
	'hardware.sbWrapperAuto': 'added automatically when you enable Secure Boot',
	'hardware.sbWrapperUnreadable': '/etc/nixos/flake.nix could not be read',
	'hardware.sbCheckSbctl': 'sbctl keys already generated',
	'hardware.sbSbctlLater': 'will be created on first SB-enabled boot',
	'hardware.sbReadyNote':
		'This box meets every prerequisite for enabling Secure Boot via lanzaboote. The "Enable Secure Boot" action that walks operators through the BIOS setup-mode visit and re-seal will land in a follow-up PR.',
	'hardware.sbBlockedNote':
		'Once the blockers above are resolved, the "Enable Secure Boot" action will become available here.',

	// ── DIMM detail ──
	'hardware.memorySlots': 'Memory slots',
	'hardware.dimmsPopulated': '{used} populated of {total}',
	'hardware.colSlot': 'Slot',
	'hardware.colSize': 'Size',
	'hardware.colType': 'Type',
	'hardware.colSpeed': 'Speed',
	'hardware.colManufacturer': 'Manufacturer',
	'hardware.colPartNumber': 'Part #',

	// ── Hardware sensors (kernel hwmon) ──
	'hardware.sensors.title': 'Hardware sensors',
	'hardware.sensors.temperatures': 'Temperatures',
	'hardware.sensors.fans': 'Fans',
	'hardware.sensors.voltages': 'Voltages',
	'hardware.sensors.none':
		'This machine exposes no hardware sensors. Virtual machines usually have none — temperatures, fan speeds and voltages are measured on the host.',
	// A chip that publishes no limit is "Normal" rather than unknown: the tone
	// label is the operator's answer, and "unknown" would be the same wording for
	// a sensor that has no limits and one the engine failed to read.
	'hardware.sensors.tone.normal': 'Normal',
	'hardware.sensors.tone.hot': 'Hot',
	'hardware.sensors.tone.critical': 'Critical',
	'hardware.sensors.maxLabel': 'max {value}',
	'hardware.sensors.criticalLabel': 'crit {value}',
	'hardware.sensors.rpmUnit': 'RPM',
	'hardware.sensors.voltUnit': 'V',

	// ── IOMMU groups ──
	'hardware.noIommuGroups': 'No IOMMU groups found',
	'hardware.noIommuBody1':
		"IOMMU is likely off in BIOS. Enable VT-d (Intel) or AMD-Vi (AMD) and reboot. ATNAS's kernel params already pass",
	'hardware.sentenceEnd': '.',
	'hardware.iommuGroups': 'IOMMU groups',
	'hardware.iommuLead1': 'Mark a device for passthrough to claim it with',
	'hardware.iommuLead2':
		'at boot — the kernel binds it before regular drivers, freeing it for assignment to a VM. Changes take effect after the next system update and reboot. Marking by vendor:device claims',
	'hardware.iommuAll': 'all',
	'hardware.iommuLead3': 'matching devices on the system.',
	'hardware.changeOne': '{count} change pending',
	'hardware.changeMany': '{count} changes pending',
	'hardware.applyWarn1': 'Apply will rewrite',
	'hardware.applyWarn2': 'and require a reboot to take effect.',
	'hardware.passthroughSaved': 'Passthrough config saved — reboot required to apply',
	'hardware.discard': 'Discard',
	'hardware.saving': 'Saving…',
	'hardware.filterPlaceholder': 'Filter by BDF, vendor, device, or driver…',
	'hardware.expandAll': 'Expand all',
	'hardware.collapseAll': 'Collapse all',
	'hardware.groupsShown': '{shown} of {total} groups',
	'hardware.groupLabel': 'Group {id}',
	'hardware.passthrough': 'Passthrough',
	'hardware.colClass': 'Class',
	'hardware.colDevice': 'Device',
	'hardware.colIds': 'IDs',
	'hardware.colDriver': 'Driver',
	'hardware.markVfio': 'Mark vfio-pci'
};

const zhHardware: Catalog = {
	'hardware.subtitle':
		'硬件总览与 IOMMU 分组。同一个 IOMMU 分组内的设备必须一起直通。',
	'hardware.loading': '正在加载…',
	'hardware.denied': '你的账号无法更改硬件直通设置。',
	'hardware.unknown': '未知',
	'hardware.unknownState': '未知',

	'hardware.cardSystem': '系统',
	'hardware.cardMemory': '内存',
	'hardware.coreOne': '{count} 核',
	'hardware.coreMany': '{count} 核',
	'hardware.threadOne': '{count} 线程',
	'hardware.threadMany': '{count} 线程',
	'hardware.slotsPopulated': '{total} 个插槽中已插 {used} 个',
	'hardware.deviceOne': '{count} 个设备',
	'hardware.deviceMany': '{count} 个设备',
	'hardware.unbound': '未绑定',

	// ── TPM 卡片 ──
	'hardware.tpmNotPresent': '未检测到',
	'hardware.tpmAbsentHelp':
		'可能是没有安装 TPM 芯片、芯片在固件中被禁用（BIOS 的 fTPM / PTT 开关），或 kernel 驱动未加载。',
	'hardware.tpmVersionUnknown': 'TPM（版本未知）',
	'hardware.tpmReady': '就绪',
	'hardware.tpmNoRm': '没有 /dev/tpmrm0',
	'hardware.tpmIncompatible': '不兼容（需要 2.0）',

	// ── Secure Boot 卡片 ──
	'hardware.sbEnabled': '已启用',
	'hardware.sbEnforcing': '正在强制执行',
	'hardware.sbSetupMode': '固件处于 setup 模式 —— 可以接受未签名的密钥注册。',
	'hardware.sbMeasuredUki': '度量启动 UKI · kernel 与 initrd 已度量进 PCR 链。',
	'hardware.sbUnsupported': '不支持',
	'hardware.sbLacksSb': '固件不支持 SB',
	'hardware.sbUnsupportedHelp':
		'这个 UEFI 版本不支持 Secure Boot（默认的 QEMU OVMF 很常见）。固件里没有可开启的选项 —— TPM PCR-7 密封仍然有效，只是少了度量启动这一层加固。',
	'hardware.sbDisabled': '已停用',
	'hardware.sbNotEnforcing': '未强制执行',
	'hardware.sbDisabledHelp':
		'TPM PCR-7 密封仍然有效，但没有度量启动链时会明显弱很多。',
	'hardware.sbChecking': '正在检查就绪状态…',
	'hardware.sbReadyShort': '可以启用 —— 见下方检查清单。',
	'hardware.sbNotReadyShort': '尚未就绪 —— 见下方检查清单。',
	'hardware.sbNoStatus': '未报告状态。',

	// ── 虚拟机客户机工具卡片 ──
	'hardware.guestTitle': '虚拟机客户机工具',
	'hardware.guestDetected': '检测到的虚拟化平台：',
	'hardware.guestEnabling': '正在启用客户机工具 —— 构建系统…',
	'hardware.guestDisabling': '正在停用客户机工具 —— 构建系统…',
	'hardware.guestActive': '已生效',
	'hardware.guestKvmActive':
		'QEMU 客户机代理在 KVM/Proxmox 下会自动运行 —— 优雅关机、时间同步与客户机 IP 上报都已就绪，无需任何操作。',
	'hardware.guestNoIp1':
		'在虚拟化平台上看不到客户机 IP？请在其虚拟机设置里打开客户机代理选项（Proxmox：',
	'hardware.guestNoIp2':
		'），然后重启虚拟机 —— 只有打开该选项后，宿主机才会打开代理通道。',
	'hardware.guestVmware1': '会启用',
	'hardware.guestVmware2':
		'，让 vCenter/ESXi 能够优雅关闭客户机（干净停止并卸载）、同步时间并上报客户机 IP。启用时下载，并随系统重建生效 —— 无需重启。',
	'hardware.guestHyperv':
		'启用 Hyper-V 集成服务（优雅关机、时间同步、心跳）。随系统重建生效。',
	'hardware.guestGeneric':
		'启用 VMware 与 Hyper-V 集成。两者会根据实际运行的虚拟化平台自行判断，因此只有匹配的那个会真正生效。随系统重建生效。',
	'hardware.enable': '启用',
	'hardware.disable': '停用',
	'hardware.enabledBadge': '已启用',
	'hardware.building': '正在构建…',
	'hardware.rebuilding': '正在重建…',
	'hardware.rebuildFailed': '上次重建失败 —— 见下方日志。',

	// ── Secure Boot 就绪检查卡片 ──
	'hardware.sbReadinessTitle': 'Secure Boot · 就绪状态',
	'hardware.sbAllChecksPass': '所有检查均通过',
	'hardware.sbNotReady': '尚未就绪',
	'hardware.sbBlocker': '阻塞项：',
	'hardware.sbCheckUefi': 'UEFI 启动',
	'hardware.sbCheckFirmware': '固件支持 Secure Boot',
	'hardware.sbCheckOff': 'Secure Boot 当前已关闭（可以启用）',
	'hardware.sbCheckTpm2': 'TPM2 可用',
	'hardware.sbCheckEsp': 'ESP 余量',
	'hardware.sbEspDetail': '剩余 {free} · 需要 {required}',
	'hardware.sbEspNoMount': '/boot 不是独立挂载点',
	'hardware.sbCheckWrapper': '包装 flake 声明了 lanzaboote 输入',
	'hardware.sbWrapperAuto': '启用 Secure Boot 时会自动添加',
	'hardware.sbWrapperUnreadable': '无法读取 /etc/nixos/flake.nix',
	'hardware.sbCheckSbctl': 'sbctl 密钥已生成',
	'hardware.sbSbctlLater': '将在首次启用 SB 的启动中创建',
	'hardware.sbReadyNote':
		'这台设备已满足通过 lanzaboote 启用 Secure Boot 的全部前提条件。引导操作员进入 BIOS setup 模式并重新密封的「启用 Secure Boot」操作将在后续 PR 中提供。',
	'hardware.sbBlockedNote':
		'上方的阻塞项解决后，「启用 Secure Boot」操作就会在这里出现。',

	// ── 内存条详情 ──
	'hardware.memorySlots': '内存插槽',
	'hardware.dimmsPopulated': '已插 {used} 条，共 {total} 条',
	'hardware.colSlot': '插槽',
	'hardware.colSize': '容量',
	'hardware.colType': '类型',
	'hardware.colSpeed': '速率',
	'hardware.colManufacturer': '厂商',
	'hardware.colPartNumber': '型号',

	// ── 硬件传感器（内核 hwmon） ──
	'hardware.sensors.title': '硬件传感器',
	'hardware.sensors.temperatures': '温度',
	'hardware.sensors.fans': '风扇',
	'hardware.sensors.voltages': '电压',
	'hardware.sensors.none':
		'这台机器没有暴露任何硬件传感器。虚拟机通常没有 —— 温度、风扇转速和电压由宿主机测量。',
	'hardware.sensors.tone.normal': '正常',
	'hardware.sensors.tone.hot': '偏热',
	'hardware.sensors.tone.critical': '临界',
	'hardware.sensors.maxLabel': '上限 {value}',
	'hardware.sensors.criticalLabel': '临界点 {value}',
	'hardware.sensors.rpmUnit': 'RPM',
	'hardware.sensors.voltUnit': 'V',

	// ── IOMMU 分组 ──
	'hardware.noIommuGroups': '未找到 IOMMU 分组',
	'hardware.noIommuBody1':
		'BIOS 里的 IOMMU 很可能没有开启。请开启 VT-d（Intel）或 AMD-Vi（AMD）后重启。ATNAS 的 kernel 参数已经传入',
	'hardware.sentenceEnd': '。',
	'hardware.iommuGroups': 'IOMMU 分组',
	'hardware.iommuLead1': '将设备标记为直通，即可用',
	'hardware.iommuLead2':
		'在启动时占用它 —— kernel 会在常规驱动之前绑定该设备，从而把它释放出来供分配给虚拟机。更改会在下次系统更新并重启后生效。按 vendor:device 标记会占用系统中',
	'hardware.iommuAll': '所有',
	'hardware.iommuLead3': '匹配的设备。',
	'hardware.changeOne': '{count} 项更改待应用',
	'hardware.changeMany': '{count} 项更改待应用',
	'hardware.applyWarn1': '应用会重写',
	'hardware.applyWarn2': '并需要重启才能生效。',
	'hardware.passthroughSaved': '直通配置已保存 —— 需要重启才能生效',
	'hardware.discard': '放弃',
	'hardware.saving': '正在保存…',
	'hardware.filterPlaceholder': '按 BDF、厂商、设备或驱动筛选…',
	'hardware.expandAll': '全部展开',
	'hardware.collapseAll': '全部折叠',
	'hardware.groupsShown': '共 {total} 组，显示 {shown} 组',
	'hardware.groupLabel': '组 {id}',
	'hardware.passthrough': '直通',
	'hardware.colClass': '类别',
	'hardware.colDevice': '设备',
	'hardware.colIds': 'ID',
	'hardware.colDriver': '驱动',
	'hardware.markVfio': '标记为 vfio-pci'
};

// ── UPS ──────────────────────────────────────────────────────────────────────
const enUps: Catalog = {
	'ups.subtitle': 'Uninterruptible power supply monitoring and shutdown policy via NUT.',
	'ups.loading': 'Loading...',
	'ups.denied': 'Your account cannot change UPS settings.',
	'ups.saved': 'UPS configuration saved',

	'ups.statusTitle': 'UPS Status',
	'ups.status': 'Status',
	'ups.battery': 'Battery',
	'ups.runtime': 'Runtime',
	'ups.load': 'Load',
	'ups.inputVoltage': 'Input Voltage',
	'ups.outputVoltage': 'Output Voltage',
	'ups.model': 'Model',
	'ups.serial': 'Serial',
	'ups.runtimeHoursMinutes': '{hours}h {minutes}m',
	'ups.runtimeMinutesSeconds': '{minutes}m {seconds}s',

	'ups.sourceTitle': 'UPS Source',
	'ups.sourceLocal': 'Local UPS',
	'ups.sourceRemote': 'Remote NUT server',
	'ups.driver': 'Driver',
	'ups.driverHelp': 'NUT driver for your UPS hardware.',
	'ups.driverUsbhid': 'usbhid-ups (USB HID)',
	'ups.driverBlazer': 'blazer_usb (Megatec/Q1 USB)',
	'ups.driverBlazerShort': 'blazer_usb (Megatec USB)',
	'ups.driverNutdrvQx': 'nutdrv_qx (Q* protocol USB)',
	'ups.driverNutdrvQxShort': 'nutdrv_qx (Q* USB)',
	'ups.driverSnmp': 'snmp-ups (SNMP)',
	'ups.driverApcsmart': 'apcsmart (APC Smart serial)',
	'ups.driverApcsmartShort': 'apcsmart (APC serial)',
	'ups.port': 'Port',
	'ups.portHelp': '"auto" for USB, or a device path like /dev/ttyS0.',
	'ups.upsName': 'UPS Name',
	'ups.upsNameHelp': 'Identifier for upsc (e.g. "ups").',
	'ups.description': 'Description',
	'ups.descriptionPlaceholder': 'My UPS',
	'ups.serverHost': 'Server host',
	'ups.serverHostPlaceholder': 'ups.lan or 10.0.0.5',
	'ups.serverHostHelp':
		'Hostname or IP of the existing NUT server (e.g. Ubiquiti UPS, Synology).',
	'ups.remotePortHelp': 'Default 3493.',
	'ups.remoteUpsNameHelp': 'Name the remote upsd uses for the UPS.',
	'ups.username': 'Username',
	'ups.usernameHelp': 'As configured in the remote upsd.users.',
	'ups.password': 'Password',

	'ups.shutdownPolicy': 'Shutdown Policy',
	'ups.batteryThreshold': 'Battery threshold (%)',
	'ups.batteryThresholdHelp': 'Shutdown when battery drops below this.',
	'ups.onBatteryTimeout': 'On-battery timeout (s)',
	'ups.onBatteryTimeoutHelp': 'Shutdown after N seconds on battery. 0 = disabled.',
	'ups.shutdownCommand': 'Shutdown command',
	'ups.save': 'Save UPS Configuration',
	'ups.saving': 'Saving...',
	'ups.restartNote': 'If NUT is running, services will be restarted automatically.',

	// NUT status flags, as rendered next to the raw flag string.
	'ups.stateOL': 'Online',
	'ups.stateOB': 'On Battery',
	'ups.stateLB': 'Low Battery',
	'ups.stateHB': 'High Battery',
	'ups.stateRB': 'Replace Battery',
	'ups.stateCHRG': 'Charging',
	'ups.stateDISCHRG': 'Discharging',
	'ups.stateBYPASS': 'Bypass',
	'ups.stateCAL': 'Calibrating',
	'ups.stateOFF': 'Offline',
	'ups.stateOVER': 'Overloaded',
	'ups.stateTRIM': 'Trimming',
	'ups.stateBOOST': 'Boosting',
	'ups.stateFSD': 'Forced Shutdown'
};

const zhUps: Catalog = {
	'ups.subtitle': '通过 NUT 监控不间断电源（UPS）并设置关机策略。',
	'ups.loading': '正在加载…',
	'ups.denied': '你的账号无法更改 UPS 设置。',
	'ups.saved': 'UPS 配置已保存',

	'ups.statusTitle': 'UPS 状态',
	'ups.status': '状态',
	'ups.battery': '电池',
	'ups.runtime': '续航',
	'ups.load': '负载',
	'ups.inputVoltage': '输入电压',
	'ups.outputVoltage': '输出电压',
	'ups.model': '型号',
	'ups.serial': '序列号',
	'ups.runtimeHoursMinutes': '{hours} 小时 {minutes} 分',
	'ups.runtimeMinutesSeconds': '{minutes} 分 {seconds} 秒',

	'ups.sourceTitle': 'UPS 数据来源',
	'ups.sourceLocal': '本地 UPS',
	'ups.sourceRemote': '远程 NUT 服务器',
	'ups.driver': '驱动',
	'ups.driverHelp': '用于你的 UPS 硬件的 NUT 驱动。',
	'ups.driverUsbhid': 'usbhid-ups（USB HID）',
	'ups.driverBlazer': 'blazer_usb（Megatec/Q1 USB）',
	'ups.driverBlazerShort': 'blazer_usb（Megatec USB）',
	'ups.driverNutdrvQx': 'nutdrv_qx（Q* 协议 USB）',
	'ups.driverNutdrvQxShort': 'nutdrv_qx（Q* USB）',
	'ups.driverSnmp': 'snmp-ups（SNMP）',
	'ups.driverApcsmart': 'apcsmart（APC Smart 串口）',
	'ups.driverApcsmartShort': 'apcsmart（APC 串口）',
	'ups.port': '端口',
	'ups.portHelp': 'USB 连接填 "auto"，也可填写形如 /dev/ttyS0 的设备路径。',
	'ups.upsName': 'UPS 名称',
	'ups.upsNameHelp': 'upsc 使用的标识符（例如 "ups"）。',
	'ups.description': '描述',
	'ups.descriptionPlaceholder': '我的 UPS',
	'ups.serverHost': '服务器地址',
	'ups.serverHostPlaceholder': 'ups.lan 或 10.0.0.5',
	'ups.serverHostHelp':
		'现有 NUT 服务器的主机名或 IP（例如 Ubiquiti UPS、Synology）。',
	'ups.remotePortHelp': '默认 3493。',
	'ups.remoteUpsNameHelp': '远程 upsd 为这个 UPS 使用的名称。',
	'ups.username': '用户名',
	'ups.usernameHelp': '与远程 upsd.users 中的配置一致。',
	'ups.password': '密码',

	'ups.shutdownPolicy': '关机策略',
	'ups.batteryThreshold': '电池阈值（%）',
	'ups.batteryThresholdHelp': '电池低于此值时关机。',
	'ups.onBatteryTimeout': '电池供电超时（秒）',
	'ups.onBatteryTimeoutHelp': '电池供电 N 秒后关机。0 = 关闭该策略。',
	'ups.shutdownCommand': '关机命令',
	'ups.save': '保存 UPS 配置',
	'ups.saving': '正在保存…',
	'ups.restartNote': '如果 NUT 正在运行，相关服务会被自动重启。',

	'ups.stateOL': '市电供电',
	'ups.stateOB': '电池供电',
	'ups.stateLB': '电池电量低',
	'ups.stateHB': '电池电量高',
	'ups.stateRB': '需更换电池',
	'ups.stateCHRG': '充电中',
	'ups.stateDISCHRG': '放电中',
	'ups.stateBYPASS': '旁路',
	'ups.stateCAL': '校准中',
	'ups.stateOFF': '离线',
	'ups.stateOVER': '过载',
	'ups.stateTRIM': '降压调节',
	'ups.stateBOOST': '升压补偿',
	'ups.stateFSD': '强制关机'
};

// ── services ─────────────────────────────────────────────────────────────────
const enServices: Catalog = {
	'services.loading': 'Loading...',
	'services.saving': 'Saving...',
	'services.applying': 'Applying...',
	'services.settingsApplied': 'Settings applied',
	'services.unknownError': 'unknown error',
	'services.requestFailed': 'The request failed. Refreshing the current service state.',

	// ── enabled/disabled + running/stopped wording, reused everywhere ──
	'services.enabledState': 'Enabled',
	'services.disabledState': 'Disabled',
	'services.runningState': 'running',
	'services.stoppedState': 'stopped',
	'services.enable': 'Enable',
	'services.disable': 'Disable',
	'services.enabling': 'Enabling',
	'services.disabling': 'Disabling',
	'services.enablingProgress': 'Enabling...',
	'services.disablingProgress': 'Disabling...',
	'services.configure': 'Configure',
	'services.openSharing': 'Configure in Sharing',
	'services.openUps': 'Open UPS settings',
	'services.toggleTitle': '{action} {service}',
	'services.toggledOff': '{service} disabled',
	'services.toggledOn': '{service} enabled',
	'services.resultSentence': '{state} and {run}.',
	'services.titleAdmin': 'Administrator access is required to manage this system service',
	'services.titleUnscoped': 'Unscoped operator access is required to manage this protocol',

	// ── service table ──
	'services.colService': 'Service',
	'services.colStatus': 'Status',
	'services.colRunning': 'Running',
	'services.colActions': 'Actions',
	'services.groupSharing': 'Sharing Protocols',
	'services.groupAppRuntime': 'App Runtime',
	'services.groupSystem': 'System Services',

	// ── activity sidebar ──
	'services.activityTitle': 'Service activity',
	'services.activitySubtitle': 'Recent actions on this page.',
	'services.clear': 'Clear',
	'services.activityEmpty': 'Service enable and disable progress will appear here.',
	'services.viewLogs': 'View full system logs',
	'services.waitingForManager': 'Waiting for the service manager to finish.',
	'services.nutApplyDetail':
		'Applying firewall rules, probing the UPS over USB, and starting NUT services. This can take up to two minutes.',

	// ── NFS tuning ──
	'services.nfsThreads': 'Threads',
	'services.nfsThreadsHelp': 'Kernel nfsd threads (default: 8).',
	'services.nfsLeaseTime': 'Lease time (s)',
	'services.nfsGraceTime': 'Grace time (s)',

	// ── SMB tuning ──
	'services.smbMaxConnections': 'Max connections',
	'services.smbUnlimited': '0 = unlimited.',
	'services.smbDeadTime': 'Dead time (min)',
	'services.smbSocketOptions': 'Socket options',

	// ── iSCSI / NVMe-oF tuning ──
	'services.iscsiQueueDepth': 'Command queue depth',
	'services.iscsiLoginTimeout': 'Login timeout (s)',
	'services.baseIqn': 'Base IQN',
	'services.baseIqnHelp':
		'Prefix for new iSCSI targets (e.g. iqn.2137-04.storage.nasty). Existing target IQNs stay unchanged.',
	'services.baseNqn': 'Base NQN',
	'services.baseNqnHelp':
		'Prefix for new NVMe-oF subsystems (e.g. nqn.2137-04.storage.nasty). Existing NQNs stay unchanged.',
	'services.applyTuning': 'Apply Tuning',
	'services.saveIqn': 'Save IQN',
	'services.baseIqnUpdated': 'Base IQN updated',
	'services.baseNqnUpdated': 'Base NQN updated',

	// ── UPS panel inside the NUT service row ──
	'services.upsStatus': 'Status',
	'services.upsInput': 'Input',
	'services.nutDriver': 'Driver',
	'services.nutPortHelp': '"auto" for USB.',
	'services.nutShutdownAtBattery': 'Shutdown at battery (%)',
	'services.nutDisabledNote': '0 = disabled.',
	'services.upsApplied': 'UPS configuration applied',
	'services.upsRestartFailed': 'UPS configuration saved, but NUT restart failed: {error}',
	'services.upsApplyLost': 'UPS configuration saved, but apply status was lost',
	'services.upsRestartPending':
		'UPS configuration saved, but NUT restart is still in progress',

	// ── watchdog ──
	'services.watchdogSaved': 'Watchdog configuration saved',
	'services.watchdogConfirmTitle': 'Enable watchdog?',
	'services.watchdogConfirmBody':
		'Low-memory failures can reboot immediately; persistent load or ping failures can also reboot this appliance. Every ping target must remain reachable.',
	'services.watchdogIntro':
		'These checks are reboot policies, not alerts. Low-memory failures can reboot immediately; load and ping failures are retried before reboot. The daemon also detects severe process and file-table failures. Hardware watchdog devices are not claimed automatically.',
	'services.watchdogMaxLoad': 'Maximum load average',
	'services.watchdogOneMinute': '1 minute',
	'services.watchdogFiveMinutes': '5 minutes',
	'services.watchdogFifteenMinutes': '15 minutes',
	'services.watchdogLoadHelp':
		'Set all three to 0 to disable load monitoring. Enabled thresholds must be at least 2.',
	'services.watchdogMinMemory': 'Minimum reclaimable memory (MiB)',
	'services.watchdogMinMemoryHelp':
		'0 disables the check. Falling below a non-zero value triggers an immediate reboot.',
	'services.watchdogPingTargets': 'IPv4 ping targets',
	'services.watchdogPingHelp':
		'One numeric IPv4 address per line. Every target must respond.',
	'services.wdLoadWhole': 'Load thresholds must be whole numbers.',
	'services.wdLoadAll': 'Set all three load thresholds, or set all three to 0.',
	'services.wdLoadMin': 'Enabled load thresholds must be at least 2.',
	'services.wdMemoryWhole': 'Minimum free memory must be a whole number.',

	// ── SSH ──
	'services.sshAllowPassword': 'Allow password authentication',
	'services.sshPasswordWarning':
		'Password authentication is enabled. Add an SSH key and disable it for better security.',
	'services.sshAuthorizedKeys': 'Authorized Keys ({count})',
	'services.sshNoKeys': 'No SSH keys configured.',
	'services.sshAddKey': 'Add Key',
	'services.sshKeyAdded': 'SSH key added',
	'services.sshKeyRemoved': 'SSH key removed',
	'services.sshRemoveTitle': 'Remove this SSH key?',
	'services.sshRemoveBody':
		"The key ({fingerprint}…) will no longer be able to log in. If this is the key you used to SSH into this box, you'll lose your shell access.",
	'services.sshPwEnabled': 'Password auth enabled',
	'services.sshPwDisabled': 'Password auth disabled',

	// ── Backup Server (rest-server) ──
	'services.restStoragePath': 'Storage path',
	'services.restStoragePathHelp':
		'Subvolume created automatically if path is under /fs/.',
	'services.restPathUpdated': 'Backup Server path updated',
	'services.restCredentials': 'Receiver credentials',
	'services.restCredentialsHelp':
		'Required by source-side NASties pointing backups at this Backup Server. Paste into the backup profile URL:',
	'services.hide': 'Hide',
	'services.show': 'Show',
	'services.rotate': 'Rotate',
	'services.rotateTitle': 'Rotate Backup Server credentials?',
	'services.rotateBody':
		'A fresh random password is generated and the rest-server is restarted. EVERY source-side backup profile that points at this Backup Server must be updated with the new URL before its next run — otherwise the run will fail with HTTP 401.',
	'services.rotateDone': 'Credentials rotated — update source-side profile URLs',
	'services.username': 'Username',
	'services.password': 'Password',
	'services.copy': 'Copy',
	'services.copied': 'Copied!',
	'services.clipboardUnavailable':
		'Clipboard not available — select the value and copy manually',
	'services.copyFailed': 'Copy failed — select the value and copy manually',
	'services.trustedCa': 'Trusted CA certificate',
	'services.trustedCaAcme':
		"Not required — this box's TLS leaf is publicly trusted via ACME. Expand only if a source box explicitly needs to pin this CA.",
	'services.trustedCaHelp':
		'Paste into the source-side backup profile\'s "Trusted CA certificate" field so its HTTPS connection to this Backup Server validates.',
	'services.downloadCrt': 'Download .crt',
	'services.loadCertificate': 'Load certificate',
	'services.caCertError': 'Load CA cert: {error}',

	// ── Docker (app runtime) ──
	'services.dockerEnabled': 'Docker enabled — starting runtime',
	'services.dockerDisabled': 'Docker disabled',
	'services.dockerStorage': 'Storage:',
	'services.dockerVersion': 'Version:',
	'services.dockerMemory': 'Memory:',
	'services.dockerStorageFs': 'Storage filesystem:',
	'services.dockerStorageFsHelp': 'Docker data will be stored on this filesystem.',
	'services.cleanupUnusedImages': 'Cleanup Unused Images',
	'services.cleanupComplete': 'Cleanup complete'
};

const zhServices: Catalog = {
	'services.loading': '正在加载…',
	'services.saving': '正在保存…',
	'services.applying': '正在应用…',
	'services.settingsApplied': '设置已应用',
	'services.unknownError': '未知错误',
	'services.requestFailed': '请求失败，正在刷新当前服务状态。',

	'services.enabledState': '已启用',
	'services.disabledState': '已停用',
	'services.runningState': '运行中',
	'services.stoppedState': '已停止',
	'services.enable': '启用',
	'services.disable': '停用',
	'services.enabling': '正在启用',
	'services.disabling': '正在停用',
	'services.enablingProgress': '正在启用…',
	'services.disablingProgress': '正在停用…',
	'services.configure': '配置',
	'services.openSharing': '在「共享」中配置',
	'services.openUps': '打开 UPS 设置',
	'services.toggleTitle': '{action} {service}',
	'services.toggledOff': '{service} 已停用',
	'services.toggledOn': '{service} 已启用',
	'services.resultSentence': '{state}，{run}。',
	'services.titleAdmin': '管理此系统服务需要管理员权限',
	'services.titleUnscoped': '管理此协议需要未受限的操作员权限',

	'services.colService': '服务',
	'services.colStatus': '状态',
	'services.colRunning': '运行',
	'services.colActions': '操作',
	'services.groupSharing': '共享协议',
	'services.groupAppRuntime': '应用运行时',
	'services.groupSystem': '系统服务',

	'services.activityTitle': '服务活动',
	'services.activitySubtitle': '本页最近的操作。',
	'services.clear': '清空',
	'services.activityEmpty': '服务的启用与停用进度会显示在这里。',
	'services.viewLogs': '查看完整系统日志',
	'services.waitingForManager': '正在等待服务管理器完成。',
	'services.nutApplyDetail':
		'正在应用防火墙规则、通过 USB 探测 UPS，并启动 NUT 服务。这最多可能需要两分钟。',

	'services.nfsThreads': '线程数',
	'services.nfsThreadsHelp': 'kernel nfsd 线程数（默认 8）。',
	'services.nfsLeaseTime': '租约时间（秒）',
	'services.nfsGraceTime': '宽限时间（秒）',

	'services.smbMaxConnections': '最大连接数',
	'services.smbUnlimited': '0 = 不限制。',
	'services.smbDeadTime': '空闲断开时间（分钟）',
	'services.smbSocketOptions': '套接字选项',

	'services.iscsiQueueDepth': '命令队列深度',
	'services.iscsiLoginTimeout': '登录超时（秒）',
	'services.baseIqn': '基础 IQN',
	'services.baseIqnHelp':
		'新建 iSCSI 目标使用的前缀（例如 iqn.2137-04.storage.nasty）。已有目标的 IQN 保持不变。',
	'services.baseNqn': '基础 NQN',
	'services.baseNqnHelp':
		'新建 NVMe-oF 子系统使用的前缀（例如 nqn.2137-04.storage.nasty）。已有 NQN 保持不变。',
	'services.applyTuning': '应用调优',
	'services.saveIqn': '保存 IQN',
	'services.baseIqnUpdated': '基础 IQN 已更新',
	'services.baseNqnUpdated': '基础 NQN 已更新',

	'services.upsStatus': '状态',
	'services.upsInput': '输入',
	'services.nutDriver': '驱动',
	'services.nutPortHelp': 'USB 连接填 "auto"。',
	'services.nutShutdownAtBattery': '电量低于此值时关机（%）',
	'services.nutDisabledNote': '0 = 关闭该策略。',
	'services.upsApplied': 'UPS 配置已应用',
	'services.upsRestartFailed': 'UPS 配置已保存，但 NUT 重启失败：{error}',
	'services.upsApplyLost': 'UPS 配置已保存，但应用状态丢失了',
	'services.upsRestartPending': 'UPS 配置已保存，但 NUT 重启仍在进行中',

	'services.watchdogSaved': '看门狗配置已保存',
	'services.watchdogConfirmTitle': '启用看门狗？',
	'services.watchdogConfirmBody':
		'内存不足会立即触发重启；持续的负载或 ping 失败也可能重启这台设备。每个 ping 目标都必须保持可达。',
	'services.watchdogIntro':
		'这些检查是重启策略，不是告警。内存不足会立即触发重启；负载与 ping 失败会在重启前重试。该守护进程还会检测严重的进程与文件表故障。硬件看门狗设备不会被自动占用。',
	'services.watchdogMaxLoad': '最大平均负载',
	'services.watchdogOneMinute': '1 分钟',
	'services.watchdogFiveMinutes': '5 分钟',
	'services.watchdogFifteenMinutes': '15 分钟',
	'services.watchdogLoadHelp': '三项全部设为 0 可关闭负载监控。启用的阈值至少为 2。',
	'services.watchdogMinMemory': '最小可回收内存（MiB）',
	'services.watchdogMinMemoryHelp':
		'0 表示关闭该检查。低于非零值时将立即重启。',
	'services.watchdogPingTargets': 'IPv4 ping 目标',
	'services.watchdogPingHelp': '每行一个数字 IPv4 地址。每个目标都必须有响应。',
	'services.wdLoadWhole': '负载阈值必须是整数。',
	'services.wdLoadAll': '请将三个负载阈值全部填写，或全部设为 0。',
	'services.wdLoadMin': '启用的负载阈值至少为 2。',
	'services.wdMemoryWhole': '最小可用内存必须是整数。',

	'services.sshAllowPassword': '允许密码认证',
	'services.sshPasswordWarning':
		'密码认证已启用。建议添加 SSH 公钥并关闭密码认证，以获得更好的安全性。',
	'services.sshAuthorizedKeys': '已授权公钥（{count}）',
	'services.sshNoKeys': '尚未配置任何 SSH 公钥。',
	'services.sshAddKey': '添加公钥',
	'services.sshKeyAdded': 'SSH 公钥已添加',
	'services.sshKeyRemoved': 'SSH 公钥已移除',
	'services.sshRemoveTitle': '移除此 SSH 公钥？',
	'services.sshRemoveBody':
		'该公钥（{fingerprint}…）将无法再登录。如果这正是你用来 SSH 登录本机的公钥，你将失去 shell 访问权限。',
	'services.sshPwEnabled': '密码认证已启用',
	'services.sshPwDisabled': '密码认证已停用',

	'services.restStoragePath': '存储路径',
	'services.restStoragePathHelp': '若路径位于 /fs/ 之下，子卷会自动创建。',
	'services.restPathUpdated': '备份服务器路径已更新',
	'services.restCredentials': '接收端凭据',
	'services.restCredentialsHelp':
		'指向此备份服务器的源端 NASties 需要用到。请粘贴到备份配置的 URL 中：',
	'services.hide': '隐藏',
	'services.show': '显示',
	'services.rotate': '轮换',
	'services.rotateTitle': '轮换备份服务器凭据？',
	'services.rotateBody':
		'系统会生成一个新的随机密码并重启 rest-server。所有指向此备份服务器的源端备份配置都必须在下一次运行前更新为新的 URL —— 否则该次运行会以 HTTP 401 失败。',
	'services.rotateDone': '凭据已轮换 —— 请更新源端配置中的 URL',
	'services.username': '用户名',
	'services.password': '密码',
	'services.copy': '复制',
	'services.copied': '已复制！',
	'services.clipboardUnavailable': '剪贴板不可用 —— 请手动选中该值并复制',
	'services.copyFailed': '复制失败 —— 请手动选中该值并复制',
	'services.trustedCa': '受信任的 CA 证书',
	'services.trustedCaAcme':
		'无需填写 —— 本机的 TLS 叶子证书已通过 ACME 获得公开信任。只有当某台源端设备明确需要固定此 CA 时才需要展开。',
	'services.trustedCaHelp':
		'请粘贴到源端备份配置的「受信任的 CA 证书」字段，使其到本备份服务器的 HTTPS 连接能够通过校验。',
	'services.downloadCrt': '下载 .crt',
	'services.loadCertificate': '加载证书',
	'services.caCertError': '加载 CA 证书：{error}',

	'services.dockerEnabled': 'Docker 已启用 —— 正在启动运行时',
	'services.dockerDisabled': 'Docker 已停用',
	'services.dockerStorage': '存储：',
	'services.dockerVersion': '版本：',
	'services.dockerMemory': '内存：',
	'services.dockerStorageFs': '存储文件系统：',
	'services.dockerStorageFsHelp': 'Docker 数据将存放在这个文件系统上。',
	'services.cleanupUnusedImages': '清理未使用的镜像',
	'services.cleanupComplete': '清理完成'
};

// ── update ───────────────────────────────────────────────────────────────────
const enUpdate: Catalog = {
	'update.loading': 'Loading...',
	'update.saving': 'Saving...',
	'update.sentenceEnd': '.',
	'update.none': 'none',

	'update.tabVersion': 'Version',
	'update.tabGenerations': 'Generations',
	'update.tabFirmware': 'Firmware',

	// ── failure banners ──
	'update.lastAttemptFailed': 'Last update attempt failed',
	'update.lastAttemptBody1':
		"The most recent update didn't complete — the system kept running the previous generation. If disk space ran out, use",
	'update.lastAttemptBody2': ' to reclaim old generations and re-sync',
	'update.lastAttemptBody3':
		". Then start the same action again: check and upgrade a development build, use Upgrade for a tagged release, or resubmit the selected Upstream inputs. The log below has the failed attempt's journal output.",
	'update.githubUnreachable': "Couldn't reach GitHub",
	'update.retrying': 'Retrying...',
	'update.staleTracking':
		'The "Tracking / Latest" column shows the last successful check (may be stale).',

	// ── current build / tagged release ──
	'update.developmentBuild': 'Development Build',
	'update.currentVersion': 'Current Version',
	'update.colInput': 'Input',
	'update.colLocked': 'Locked',
	'update.colTracking': 'Tracking / Latest',
	'update.upToDate': '(up to date)',
	'update.new': '(new)',
	'update.checking': 'Checking...',
	'update.checkForUpdates': 'Check for Updates',
	'update.starting': 'Starting...',
	'update.upgrade': 'Upgrade',
	'update.syncBcachefs': 'Sync bcachefs → {ref}',
	'update.syncBcachefsTitle':
		'Your bcachefs pin differs from the version bundled with this ATNAS release. Re-pin to it and rebuild.',
	'update.switching': 'Switching...',
	'update.taggedRelease': 'Tagged Release',
	'update.fetching': 'Fetching...',
	'update.lookupFailed': 'Lookup failed',
	'update.latest': 'Latest',
	'update.switchToRelease': 'Switch to release',
	'update.onThisRelease': 'You are on this release.',
	'update.releaseFetchFailed': 'Could not fetch release info.',

	// ── upstream inputs ──
	'update.upstream': 'Upstream',
	'update.upstreamHelp': 'Edit live flake input URLs and rebuild from /etc/nixos.',
	'update.locked': 'locked',
	'update.updateLabel': 'Update',
	'update.tailscaleNote':
		'Tailscale cannot self-update on NixOS. Refreshing this input installs the latest cached package through an atomic system generation.',
	'update.inputSelectedOne': '{count} input selected for refresh.',
	'update.inputSelectedMany': '{count} inputs selected for refresh.',
	'update.noSelection': 'No refresh selected yet.',
	'update.switchButton': 'Switch',
	'update.labelTailscale': 'Tailscale package source',

	// ── build space override ──
	'update.buildOverrideTitle': 'Recovery: build space override',
	'update.buildOverrideActive': 'Spillover active — sandbox lives on',
	'update.buildOverrideHint':
		'Last-resort knob. Only useful when upgrades fail with ENOSPC on a tight rootfs.',
	'update.buildIntro1': 'Normally the Nix sandbox lives on',
	'update.buildIntro2': "(tmpfs in RAM, spilling to root) — that's where it belongs.",
	'update.buildIntroWarn': "Don't change this unless upgrades are failing with ENOSPC.",
	'update.buildIntro3': 'When enabled, the engine runs the rebuild in single-user mode (',
	'update.buildIntro4': ') with',
	'update.buildIntro5':
		' so the sandbox spills onto the chosen bcachefs pool. Trade-off: build is slower than tmpfs and writes wear on the pool\'s SSDs during every upgrade.',
	'update.buildNote1': 'The override does not relocate',
	'update.buildNote2': '.',
	'update.buildNote3':
		'Downloaded packages and installed build outputs still need space on the store filesystem. Updates require at least 4 GiB of free store headroom before starting; large updates can need more. Run',
	'update.buildNote4': ' if old update roots or generations are retaining space.',
	'update.buildDefault': 'Default (tmpfs / root) — recommended',
	'update.buildSpillTo': 'Spill to {pool}',
	'update.buildSpilloverSet': 'Build spillover set to {path}.',
	'update.buildSpilloverDisabled': 'Build spillover disabled.',

	// ── progress / output ──
	'update.failed': 'Failed',
	'update.showOutput': 'Show output',
	'update.hideOutput': 'Hide output',
	'update.outputLabel': 'Update log output',
	'update.failedHintBefore':
		'Resolve the cause, then start the same action again above. For disk-space failures, run',
	'update.failedHintAfter': ' first.',
	'update.phaseFetch': 'Fetch',
	'update.phaseBuild': 'Build',
	'update.phaseActivate': 'Activate',
	'update.phaseDone': 'Done',
	'update.phaseSwitch': 'Switch',

	// ── confirmations + toasts ──
	'update.switchConfirmTitle': 'Switch upstream inputs?',
	'update.switchConfirmBody':
		'This will write the selected input URLs directly into /etc/nixos/flake.nix and refresh these inputs in flake.lock: {refreshed}. URL changes are always refreshed to keep flake.lock consistent. If flake.lock changes, the system rebuild starts immediately. Changed URLs: {changed}.',
	'update.switchStarted': 'Version switch started',
	'update.bcachefsConfirmTitle': 'Switch bcachefs to {ref}?',
	'update.bcachefsConfirmBody':
		'This re-pins bcachefs-tools to {ref} — the version bundled with this ATNAS release — and rebuilds immediately. You may need to reboot afterward to load the new kernel module.',
	'update.confirmSwitch': 'Switch',
	'update.confirmGoOn': 'Go on',
	'update.confirmDecline': 'Decline',
	'update.taggedConfirmTitle': 'Switch to upstream tagged release?',
	'update.taggedConfirmBody':
		'This will switch this system to the upstream tagged release {tag} and start a rebuild immediately.',
	'update.taggedStarted': 'Tagged release upgrade started',
	'update.devConfirmTitle': 'Update to latest development build?',
	'update.devConfirmBody':
		'This will fetch the latest commit from the ATNAS input and rebuild the system if there are changes.',
	'update.devStarted': 'Development build update started',

	// ── generations ──
	'update.generationsTitle': 'System Generations',
	'update.generationsHelp':
		'Each successful rebuild creates a new generation. Switch back to any previous version or label known-good configurations.',
	'update.rollbackTitle': 'Rolling back means rebooting, not switching live',
	'update.rollbackBody':
		'Crossing the firewall table rename is only safe through a generation\'s own boot transaction. A live switch leaves the previous generation\'s table in place, and deleting either table from a remote session can remove the rules that are currently enforcing - that is exactly what took this appliance off the network during the upgrade drill.',
	'update.rollbackStep1': 'Switch to the target generation in this list first.',
	'update.rollbackStep2': 'Then reboot the appliance (do not delete firewall tables by hand over SSH).',
	'update.rollbackStep3': 'After the reboot, confirm the engine and Web UI are healthy; if the rolled-back system is still unhealthy, reboot once more so the old generation\'s firewall configuration loads completely.',
	'update.allLabels': 'All labels',
	'update.generationsLoading': 'Loading generations...',
	'update.noGenerationsMatch': 'No generations match this label.',
	'update.noGenerations': 'No generations found.',
	'update.colDate': 'Date',
	'update.colKernel': 'Kernel',
	'update.colStatus': 'Status',
	'update.colLabel': 'Label',
	'update.colActions': 'Actions',
	'update.genActiveBooted': 'Active & Booted',
	'update.genActive': 'Active',
	'update.genBooted': 'Booted',
	'update.labelPlaceholder': 'e.g. stable',
	'update.addLabel': 'Add label',
	'update.switchToGeneration': 'Switch to this generation',
	'update.deleteGeneration': 'Delete this generation',
	'update.genSwitchConfirmTitle': 'Switch to Generation {generation}?',
	'update.genSwitchConfirmBody':
		'The system will activate this generation. Services will restart. A reboot may be required if the kernel changed.',
	'update.genSwitching': 'Switching to generation {generation}',
	'update.labelSaved': 'Label saved',
	'update.labelRemoved': 'Label removed',
	'update.genDeleteConfirmTitle': 'Delete Generation {generation}?',
	'update.genDeleteConfirmBody':
		'This generation will be removed. You can reclaim disk space by running garbage collection afterwards.',
	'update.genDeleted': 'Generation {generation} deleted',

	// ── firmware ──
	'update.checkingFirmware': 'Checking firmware...',
	'update.firmwareUnavailable':
		'Firmware management is not available on this system (virtual machine detected).',
	'update.firmwareTitle': 'Firmware Updates',
	'update.firmwareSubtitle': 'Manage device firmware via fwupd (LVFS).',
	'update.firmwareBlocked': 'Firmware apply is blocked.',
	'update.noFirmwareDevices': 'No firmware-capable devices detected.',
	'update.colDevice': 'Device',
	'update.colVendor': 'Vendor',
	'update.colVersion': 'Version',
	'update.upToDatePlain': 'Up to date',
	'update.updating': 'Updating...',
	'update.firmwareNeedsAdmin':
		'Firmware flashing requires an unscoped Administrator session.',
	'update.firmwareConfirmTitle': 'Apply firmware update?',
	'update.firmwareConfirmBody':
		'This will flash new firmware to the device. Do not power off during the update. A reboot may be required.',
	'update.firmwareApplied': 'Firmware update applied'
};

const zhUpdate: Catalog = {
	'update.loading': '正在加载…',
	'update.saving': '正在保存…',
	'update.sentenceEnd': '。',
	'update.none': '无',

	'update.tabVersion': '版本',
	'update.tabGenerations': '系统代次',
	'update.tabFirmware': '固件',

	// ── 失败横幅 ──
	'update.lastAttemptFailed': '上次更新尝试失败',
	'update.lastAttemptBody1':
		'最近的更新没有完成 —— 系统继续运行上一个代次。如果是磁盘空间耗尽，请用',
	'update.lastAttemptBody2': '来回收旧代次并重新同步',
	'update.lastAttemptBody3':
		'。然后重新发起同一操作：检查并升级开发构建、对带标签发行版使用「升级」，或重新提交所选的 Upstream 输入。下方日志包含失败尝试的 journal 输出。',
	'update.githubUnreachable': '无法连接 GitHub',
	'update.retrying': '正在重试…',
	'update.staleTracking':
		'「跟踪 / 最新」一列显示的是上次成功检查的结果（可能已过期）。',

	// ── 当前构建 / 带标签发行版 ──
	'update.developmentBuild': '开发构建',
	'update.currentVersion': '当前版本',
	'update.colInput': '输入',
	'update.colLocked': '锁定于',
	'update.colTracking': '跟踪 / 最新',
	'update.upToDate': '（已是最新）',
	'update.new': '（有新版）',
	'update.checking': '正在检查…',
	'update.checkForUpdates': '检查更新',
	'update.starting': '正在启动…',
	'update.upgrade': '升级',
	'update.syncBcachefs': '同步 bcachefs → {ref}',
	'update.syncBcachefsTitle':
		'你的 bcachefs 固定版本与此 ATNAS 发行版内置的版本不同。可重新固定到内置版本并重建。',
	'update.switching': '正在切换…',
	'update.taggedRelease': '带标签发行版',
	'update.fetching': '正在获取…',
	'update.lookupFailed': '查询失败',
	'update.latest': '最新',
	'update.switchToRelease': '切换到发行版',
	'update.onThisRelease': '你正在使用这个发行版。',
	'update.releaseFetchFailed': '无法获取发行版信息。',

	// ── 上游输入 ──
	'update.upstream': '上游输入',
	'update.upstreamHelp': '直接编辑 flake 输入的 URL，并从 /etc/nixos 重建。',
	'update.locked': '已锁定',
	'update.updateLabel': '更新',
	'update.tailscaleNote':
		'Tailscale 在 NixOS 上无法自行更新。刷新此输入会通过一次原子化的系统代次安装最新的缓存软件包。',
	'update.inputSelectedOne': '已选择 {count} 个输入进行刷新。',
	'update.inputSelectedMany': '已选择 {count} 个输入进行刷新。',
	'update.noSelection': '尚未选择任何刷新项。',
	'update.switchButton': '切换',
	'update.labelTailscale': 'Tailscale 软件包源',

	// ── 构建空间覆盖 ──
	'update.buildOverrideTitle': '恢复：构建空间覆盖设置',
	'update.buildOverrideActive': '溢出已启用 —— 沙箱位于',
	'update.buildOverrideHint':
		'最后的应急手段。只有在根文件系统空间紧张、升级因 ENOSPC 失败时才有用。',
	'update.buildIntro1': '通常 Nix 沙箱位于',
	'update.buildIntro2': '（位于内存中的 tmpfs，会溢出到根分区）—— 这才是它该待的地方。',
	'update.buildIntroWarn': '除非升级正在因 ENOSPC 失败，否则不要改动这里。',
	'update.buildIntro3': '启用后，引擎会以单用户模式（',
	'update.buildIntro4': '）并带上',
	'update.buildIntro5':
		'运行重建，让沙箱溢出到所选的 bcachefs 池。代价是：构建比 tmpfs 慢，而且每次升级都会在该池的 SSD 上产生写入磨损。',
	'update.buildNote1': '该覆盖设置不会迁移',
	'update.buildNote2': '。',
	'update.buildNote3':
		'下载的软件包和构建产物仍然需要存储文件系统上的空间。开始更新前至少需要 4 GiB 的可用存储余量，大型更新可能需要更多。如果旧的更新结果或代次仍在占用空间，请运行',
	'update.buildNote4': '，回收被旧更新结果或代次占用的空间。',
	'update.buildDefault': '默认（tmpfs / 根分区）—— 推荐',
	'update.buildSpillTo': '溢出到 {pool}',
	'update.buildSpilloverSet': '构建溢出目录已设为 {path}。',
	'update.buildSpilloverDisabled': '构建溢出已关闭。',

	// ── 进度 / 输出 ──
	'update.failed': '失败',
	'update.showOutput': '显示输出',
	'update.hideOutput': '隐藏输出',
	'update.outputLabel': '更新日志输出',
	'update.failedHintBefore':
		'请先解决问题，然后在上方重新发起同一操作。如果是磁盘空间不足，请先运行',
	'update.failedHintAfter': '。',
	'update.phaseFetch': '获取',
	'update.phaseBuild': '构建',
	'update.phaseActivate': '激活',
	'update.phaseDone': '完成',
	'update.phaseSwitch': '切换',

	// ── 确认框与提示 ──
	'update.switchConfirmTitle': '切换上游输入？',
	'update.switchConfirmBody':
		'这会把所选的输入 URL 直接写入 /etc/nixos/flake.nix，并在 flake.lock 中刷新这些输入：{refreshed}。URL 变更总会被刷新，以保持 flake.lock 一致。如果 flake.lock 发生变化，系统重建会立即开始。发生变更的 URL：{changed}。',
	'update.switchStarted': '版本切换已开始',
	'update.bcachefsConfirmTitle': '将 bcachefs 切换到 {ref}？',
	'update.bcachefsConfirmBody':
		'这会把 bcachefs-tools 重新固定到 {ref} —— 本 ATNAS 发行版内置的版本 —— 并立即重建。之后可能需要重启才能加载新的 kernel 模块。',
	'update.confirmSwitch': '切换',
	'update.confirmGoOn': '继续',
	'update.confirmDecline': '取消',
	'update.taggedConfirmTitle': '切换到上游带标签发行版？',
	'update.taggedConfirmBody':
		'这会把本系统切换到上游带标签发行版 {tag}，并立即开始重建。',
	'update.taggedStarted': '带标签发行版升级已开始',
	'update.devConfirmTitle': '更新到最新的开发构建？',
	'update.devConfirmBody':
		'这会从 ATNAS 输入获取最新提交，如有变化则重建系统。',
	'update.devStarted': '开发构建更新已开始',

	// ── 系统代次 ──
	'update.generationsTitle': '系统代次',
	'update.generationsHelp':
		'每次成功的重建都会生成一个新的代次。你可以切回任何一个旧版本，或为已验证可用的配置加上标签。',
	'update.rollbackTitle': '回滚意味着重启设备，而不是热切换',
	'update.rollbackBody':
		'跨防火墙表改名只能由新代次自己的启动事务完成。热切换会留下上一代的表，而在远端会话里删掉任何一张表，都可能把当时正在生效的规则删掉——这正是升级演练时设备掉线的原因。',
	'update.rollbackStep1': '先在「代次」列表里切回目标代次。',
	'update.rollbackStep2': '然后重启设备（不要在远端会话里手工删防火墙表）。',
	'update.rollbackStep3': '重启后确认引擎与 Web UI 正常；若回滚后仍异常，再重启一次让旧代次的防火墙配置完整加载。',
	'update.allLabels': '全部标签',
	'update.generationsLoading': '正在加载代次…',
	'update.noGenerationsMatch': '没有与该标签匹配的代次。',
	'update.noGenerations': '未找到任何代次。',
	'update.colDate': '日期',
	'update.colKernel': 'Kernel',
	'update.colStatus': '状态',
	'update.colLabel': '标签',
	'update.colActions': '操作',
	'update.genActiveBooted': '活动且已启动',
	'update.genActive': '活动',
	'update.genBooted': '已启动',
	'update.labelPlaceholder': '例如 stable',
	'update.addLabel': '添加标签',
	'update.switchToGeneration': '切换到此代次',
	'update.deleteGeneration': '删除此代次',
	'update.genSwitchConfirmTitle': '切换到代次 {generation}？',
	'update.genSwitchConfirmBody':
		'系统将激活这个代次，服务会重启。如果 kernel 发生变化，可能需要重启。',
	'update.genSwitching': '正在切换到代次 {generation}',
	'update.labelSaved': '标签已保存',
	'update.labelRemoved': '标签已移除',
	'update.genDeleteConfirmTitle': '删除代次 {generation}？',
	'update.genDeleteConfirmBody':
		'该代次会被删除。之后可以运行垃圾回收来释放磁盘空间。',
	'update.genDeleted': '代次 {generation} 已删除',

	// ── 固件 ──
	'update.checkingFirmware': '正在检查固件…',
	'update.firmwareUnavailable': '本系统不支持固件管理（检测到虚拟机）。',
	'update.firmwareTitle': '固件更新',
	'update.firmwareSubtitle': '通过 fwupd（LVFS）管理设备固件。',
	'update.firmwareBlocked': '固件应用已被阻止。',
	'update.noFirmwareDevices': '未检测到支持固件更新的设备。',
	'update.colDevice': '设备',
	'update.colVendor': '厂商',
	'update.colVersion': '版本',
	'update.upToDatePlain': '已是最新',
	'update.updating': '正在更新…',
	'update.firmwareNeedsAdmin': '刷写固件需要未受限的管理员会话。',
	'update.firmwareConfirmTitle': '应用固件更新？',
	'update.firmwareConfirmBody':
		'这会向设备写入新的固件。更新过程中请勿断电，之后可能需要重启。',
	'update.firmwareApplied': '固件更新已应用'
};

// ── logs ─────────────────────────────────────────────────────────────────────
const enLogs: Catalog = {
	// UI copy only. The log pane itself renders engine journal text verbatim and
	// must never be translated; `logs.errorPrefix` is the one string this page
	// adds around engine output when the RPC fails.
	'logs.subtitle': 'View and stream systemd journal logs for ATNAS services.',
	'logs.selectUnit': 'Unit to show logs for',
	'logs.selectLines': 'How many lines to load',
	'logs.errorPrefix': 'Error: {error}',
	'logs.lineCount': '{count} lines',
	'logs.grepPlaceholder': 'grep pattern',
	'logs.loading': 'Loading...',
	'logs.load': 'Load',
	'logs.follow': 'Follow',
	'logs.levelLabel': "Keyword filter (text match)",
	'logs.levelAll': "All lines",
	'logs.levelError': "Contains error / failed / fatal…",
	'logs.levelWarn': "Contains warning…",
	'logs.levelInfo': "No error / warning keywords",
	'logs.keywordFilterNote': 'Keyword filters scan log text; they are not structured severity levels.',
	'logs.noMatch': 'No log lines match the current search or keyword filter.',
	'logs.clearFilters': 'Clear filters',
	'logs.stop': 'Stop',
	'logs.searchPlaceholder': 'Search / filter logs...',
	'logs.matchOne': '{count} matching line',
	'logs.matchMany': '{count} matching lines',
	'logs.empty': 'Select a service and click Load or Follow to view logs.'
};

const zhLogs: Catalog = {
	'logs.subtitle': '查看并实时跟踪 ATNAS 各项服务的 systemd journald 日志。',
	'logs.selectUnit': '要查看日志的服务单元',
	'logs.selectLines': '加载多少行',
	'logs.errorPrefix': '错误：{error}',
	'logs.lineCount': '{count} 行',
	'logs.grepPlaceholder': 'grep 模式',
	'logs.loading': '正在加载…',
	'logs.load': '加载',
	'logs.follow': '跟踪',
	'logs.levelLabel': "关键词筛选（文本匹配）",
	'logs.levelAll': "全部行",
	'logs.levelError': "含 error / failed / fatal 等字样",
	'logs.levelWarn': "含 warning 字样",
	'logs.levelInfo': "不含上述关键词",
	'logs.keywordFilterNote': '关键词筛选仅扫描日志文本，不代表结构化严重级别。',
	'logs.noMatch': '当前搜索或关键词筛选没有匹配的日志行。',
	'logs.clearFilters': '清除筛选',
	'logs.stop': '停止',
	'logs.searchPlaceholder': '搜索 / 过滤日志…',
	'logs.matchOne': '匹配 {count} 行',
	'logs.matchMany': '匹配 {count} 行',
	'logs.empty': '请选择一个服务，然后点击「加载」或「跟踪」查看日志。'
};

// ── components/SecureBootEnrollmentWizard.svelte (routes/hardware) ──
//
// The wizard is normally hidden behind a readiness probe, but when it is shown
// it is the operator's only guide through a firmware ceremony, so its copy
// follows the selected language like every page does.
//
// Two kinds of value are deliberately NOT translated:
//   - the engine's phase identifiers (`not_started`, `overlay_written`, …) —
//     they are mapped to labels, but an unknown future phase falls through to
//     the raw identifier instead of disappearing;
//   - the BIOS menu paths in the vendor hints (`Security → Secure Boot → …`) —
//     the firmware prints them in English, so translating them would send the
//     operator looking for a menu that does not exist on their screen.
const enSecureBoot: Catalog = {
	'secureBoot.title': 'Secure Boot enrollment',
	'secureBoot.badge': 'Experimental',
	'secureBoot.phase': 'Phase: {phase}',
	'secureBoot.phaseNotStarted': 'not started',
	'secureBoot.phaseOverlayWritten': 'overlay written',
	'secureBoot.phasePostEnrollment': 'post-enrollment',
	'secureBoot.phaseComplete': 'complete',
	'secureBoot.phaseAborted': 'aborted',
	'secureBoot.warnLead': 'Highly experimental.',
	'secureBoot.warnBody':
		"This is a multi-step ceremony involving a BIOS visit. Recovery from a bad enrollment requires physical or IPMI access to disable Secure Boot in firmware. Don't run this remotely without a recovery plan. Back up your bcachefs encryption keys before starting.",
	'secureBoot.loading': 'Loading…',
	'secureBoot.loadFailed': 'Could not load enrollment status.',
	'secureBoot.abortedNoticeLead': 'Previous attempt was aborted: ',
	'secureBoot.abortedNoticeTail': '. You can begin again.',
	'secureBoot.starting': 'Starting…',
	'secureBoot.beginEnrollment': 'Begin enrollment',
	'secureBoot.beginTitle': 'Begin Secure Boot enrollment',
	'secureBoot.beginBody':
		'This is highly experimental. ATNAS will write a Nix overlay that enables lanzaboote + auto-enrollment. Before you commit to firmware-level enrollment you can still abort by clicking Abort below. Continue?',
	'secureBoot.beginAction': 'Begin',
	'secureBoot.startedToast': 'Secure Boot enrollment started — overlay written.',
	'secureBoot.abortTitle': 'Abort enrollment',
	'secureBoot.abortAction': 'Abort',
	'secureBoot.abortRebuiltBody':
		"You already ran the Rebuild step earlier — the running system has lanzaboote-signed boot artifacts on the ESP. Aborting removes the Nix overlay, but you'll need to run Rebuild once more (or click Update) to revert those artifacts before they activate at next reboot. OK to abort?",
	'secureBoot.abortBody':
		'Removes the Nix overlay file. Nothing else was applied yet — the running system is unchanged. OK to abort?',
	'secureBoot.abortedToast': 'Secure Boot enrollment aborted.',
	'secureBoot.rebuildToast': 'Rebuild started — this will take several minutes.',
	'secureBoot.completeToast': 'Secure Boot enrollment marked complete.',
	'secureBoot.retryRebuild': 'Retry rebuild',
	'secureBoot.rebuildNow': 'Rebuild now',
	'secureBoot.rebuilding':
		'Rebuilding… (several minutes; the engine may briefly disconnect during the switch)',
	'secureBoot.rebuildSucceeded': 'Rebuild succeeded — signed boot artifacts on ESP.',
	'secureBoot.rebuildFailed': 'Rebuild failed.',
	'secureBoot.rebuildFailedExit': 'Rebuild failed (exit {code}).',
	'secureBoot.showOutput': 'Show rebuild output',
	'secureBoot.hideOutput': 'Hide rebuild output',
	'secureBoot.applyOverlayLead': 'Apply the overlay.',
	'secureBoot.applyOverlayBodyLead':
		'Engine wrote the Nix overlay during Begin; this step actually runs ',
	'secureBoot.applyOverlayBodyTail':
		' so lanzaboote-signed boot artifacts land on your ESP and the platform keys get staged for firmware auto-enrollment.',
	'secureBoot.rebootBiosLead': 'Reboot into BIOS / UEFI setup',
	'secureBoot.rebootBiosMid': ' and put firmware in ',
	'secureBoot.rebootBiosMode': 'Setup Mode',
	'secureBoot.rebootBiosTail': '.',
	'secureBoot.forHardware': 'For your hardware ({vendor})',
	'secureBoot.genericBlock': 'Generic',
	'secureBoot.genericLead':
		'Reboot into BIOS/UEFI setup (typically DEL or F2 at POST), find the Secure Boot section, look for ',
	'secureBoot.genericMode': 'Reset to Setup Mode',
	'secureBoot.genericMidOne': ', ',
	'secureBoot.genericEraseKey': 'Erase Platform Key',
	'secureBoot.genericMidTwo': ', or ',
	'secureBoot.genericClearKeys': 'Clear Secure Boot Keys',
	'secureBoot.genericTail': '. Save and exit. Exact wording varies by vendor and BIOS version.',
	'secureBoot.rebootBackLead': 'Reboot back into ATNAS.',
	'secureBoot.rebootBackBody':
		" systemd-boot will auto-enroll the staged keys on this boot (Setup Mode is required for the firmware to accept them). ATNAS's engine detects the transition automatically; this wizard will advance to the post-enrollment step.",
	'secureBoot.refreshStatus': 'Refresh status',
	'secureBoot.abortStillPossible': 'Abort (still possible)',
	'secureBoot.abortCleanLead': 'Abort is clean',
	'secureBoot.abortCleanBody':
		' at this point — nothing has been applied to the running system. Aborting just removes the Nix overlay.',
	'secureBoot.abortPossibleLead': 'Abort still possible',
	'secureBoot.abortPossibleBody':
		' — the rebuild has run, so abort + the next reboot are still entirely reversible from software. After your reboot with Setup Mode active, the firmware-level commit becomes irreversible.',
	'secureBoot.enforcingLead': 'Secure Boot is now enforcing.',
	'secureBoot.enforcingBody':
		" The firmware has accepted ATNAS's platform keys. Lanzaboote-signed kernel + initrd are loaded on every boot from here on; an unsigned boot artifact (memtest, rescue image, etc.) won't launch unless you disable SB in firmware again.",
	'secureBoot.rebindTitle': 'Re-bind your TPM-sealed filesystems',
	'secureBoot.rebindBodyLead':
		"Secure Boot activation changed your firmware's PCR-7 reading. Filesystems sealed against the old reading can't auto-unlock until they're re-bound under the new one. Go to ",
	'secureBoot.rebindLink': 'Filesystems',
	'secureBoot.rebindBodyMid': ' and click ',
	'secureBoot.rebindBind': 'Bind to TPM',
	'secureBoot.rebindBodyTail': ' on each row:',
	'secureBoot.noRebind': 'No TPM-sealed filesystems to re-bind on this box.',
	'secureBoot.markComplete': 'Mark enrollment complete',
	'secureBoot.markCompleteBody':
		'Marking complete just dismisses the wizard. You can re-run any of the listed re-bindings later from the Filesystems page.',
	'secureBoot.manualTitle': 'Manual unenrollment (if you ever want to back out)',
	'secureBoot.manualIntro':
		"There isn't a one-click un-enroll yet — the engine can revert the Nix side, but it can't disable Secure Boot in firmware on your behalf (that step is physical / IPMI by definition). To roll back:",
	'secureBoot.manualDisableLead': 'Disable Secure Boot in firmware.',
	'secureBoot.manualDisableBody':
		' BIOS / UEFI setup → Secure Boot → Disabled. On Proxmox VMs, toggle in the VM\'s BIOS config. On real hardware that ships with vendor PKs, you may want "Reset to Setup Mode" / "Clear Secure Boot Keys" instead, which leaves the firmware ready to be re-enrolled later.',
	'secureBoot.manualDropLead': 'Drop the overlay + state file',
	'secureBoot.manualDropTail': ' from a terminal:',
	'secureBoot.manualRebuildLead': 'Rebuild:',
	'secureBoot.manualRebuildBodyLead': 'This flips ',
	'secureBoot.manualRebuildBodyTail':
		' back to false, disables lanzaboote, restores plain systemd-boot.',
	'secureBoot.manualRebindLead': 'Re-bind any TPM-sealed filesystems.',
	'secureBoot.manualRebindBodyLead':
		' PCR-7 changes again when SB flips off, so existing ',
	'secureBoot.manualRebindBodyMid':
		' blobs are stale a second time — same fix as after enrollment, click ',
	'secureBoot.manualRebindBodyTail': ' on each row at /filesystems.',
	'secureBoot.completeOn': 'Secure Boot enrollment complete on {date}.',
	'secureBoot.stepsSupermicro':
		'Reboot, press DEL at POST (or use IPMI iKVM). Security → Secure Boot → Erase All Secure Boot Settings. Save & exit.',
	'secureBoot.stepsAsrock':
		'Reboot, press DEL at POST. Security → Secure Boot → Key Management → Reset to Setup Mode. Save & exit.',
	'secureBoot.stepsAsus':
		'Reboot, press DEL at POST. Press F7 for Advanced Mode. Boot → Secure Boot → Key Management → Clear Secure Boot Keys. Save & exit.',
	'secureBoot.stepsGigabyte':
		'Reboot, press DEL at POST. Boot → Secure Boot → PK Management → Delete PK. Save & exit.',
	'secureBoot.stepsLenovo':
		'Reboot, press F1 at POST. Security → Secure Boot → Reset to Setup Mode. Save & exit.',
	'secureBoot.stepsFramework':
		'Reboot, press F2 at POST. Security → Erase all Secure Boot Settings. Save & exit. (Some Framework batches have a buggy implementation — if it doesn’t take, clear PK, KEK and db individually.)',
	'secureBoot.stepsDell':
		'Reboot, press F2 at POST. System Security → Secure Boot → Custom Mode → Delete PK. Save & exit.',
	'secureBoot.stepsHpe':
		'Reboot, press F9 at POST. System Configuration → BIOS/Platform → Secure Boot → Reset to Setup Mode. Save & exit.'
};

const zhSecureBoot: Catalog = {
	'secureBoot.title': '安全启动注册',
	'secureBoot.badge': '实验性',
	'secureBoot.phase': '阶段：{phase}',
	'secureBoot.phaseNotStarted': '未开始',
	'secureBoot.phaseOverlayWritten': '已写入 overlay',
	'secureBoot.phasePostEnrollment': '注册后',
	'secureBoot.phaseComplete': '已完成',
	'secureBoot.phaseAborted': '已中止',
	'secureBoot.warnLead': '高度实验性。',
	'secureBoot.warnBody':
		'这是一套需要进入 BIOS 操作的多步流程。注册失败后要恢复，必须能物理接触机器或通过 IPMI 才能关闭固件中的安全启动。没有恢复方案时请勿远程操作。开始前请先备份 bcachefs 加密密钥。',
	'secureBoot.loading': '正在加载…',
	'secureBoot.loadFailed': '无法读取注册状态。',
	'secureBoot.abortedNoticeLead': '上次尝试已中止：',
	'secureBoot.abortedNoticeTail': '。可以重新开始。',
	'secureBoot.starting': '正在开始…',
	'secureBoot.beginEnrollment': '开始注册',
	'secureBoot.beginTitle': '开始安全启动注册',
	'secureBoot.beginBody':
		'此功能高度实验性。ATNAS 会写入一个启用 lanzaboote + 自动注册的 Nix overlay。在真正进入固件级注册之前，你仍可点击下方的「中止」退出。是否继续？',
	'secureBoot.beginAction': '开始',
	'secureBoot.startedToast': '安全启动注册已开始 —— 已写入 overlay。',
	'secureBoot.abortTitle': '中止注册',
	'secureBoot.abortAction': '中止',
	'secureBoot.abortRebuiltBody':
		'你此前已经执行过重建步骤 —— 运行中的系统在 ESP 上已有 lanzaboote 签名的引导产物。中止会移除 Nix overlay，但要让这些产物在下次重启激活前回退，你还需要再执行一次重建（或点击「更新」）。确定中止？',
	'secureBoot.abortBody':
		'将移除 Nix overlay 文件。尚未做其他改动 —— 运行中的系统不受影响。确定中止？',
	'secureBoot.abortedToast': '安全启动注册已中止。',
	'secureBoot.rebuildToast': '已开始重建 —— 需要数分钟。',
	'secureBoot.completeToast': '已标记安全启动注册完成。',
	'secureBoot.retryRebuild': '重试重建',
	'secureBoot.rebuildNow': '立即重建',
	'secureBoot.rebuilding': '正在重建…（需要数分钟；切换过程中引擎可能短暂断开连接）',
	'secureBoot.rebuildSucceeded': '重建成功 —— 已签名引导产物已写入 ESP。',
	'secureBoot.rebuildFailed': '重建失败。',
	'secureBoot.rebuildFailedExit': '重建失败（退出码 {code}）。',
	'secureBoot.showOutput': '显示重建输出',
	'secureBoot.hideOutput': '隐藏重建输出',
	'secureBoot.applyOverlayLead': '应用 overlay。',
	'secureBoot.applyOverlayBodyLead': '引擎在「开始」时已写入 Nix overlay；这一步会实际执行 ',
	'secureBoot.applyOverlayBodyTail':
		'，让 lanzaboote 签名的引导产物落到 ESP，并为固件自动注册准备平台密钥。',
	'secureBoot.rebootBiosLead': '重启进入 BIOS / UEFI 设置',
	'secureBoot.rebootBiosMid': '，并把固件置于',
	'secureBoot.rebootBiosMode': '设置模式（Setup Mode）',
	'secureBoot.rebootBiosTail': '。',
	'secureBoot.forHardware': '针对你的硬件（{vendor}）',
	'secureBoot.genericBlock': '通用步骤',
	'secureBoot.genericLead':
		'重启进入 BIOS/UEFI 设置（通常在开机自检时按 DEL 或 F2），找到 Secure Boot 分区，选择 ',
	'secureBoot.genericMode': '重置为设置模式（Reset to Setup Mode）',
	'secureBoot.genericMidOne': '、',
	'secureBoot.genericEraseKey': '清除平台密钥（Erase Platform Key）',
	'secureBoot.genericMidTwo': '，或 ',
	'secureBoot.genericClearKeys': '清除安全启动密钥（Clear Secure Boot Keys）',
	'secureBoot.genericTail': '。保存并退出。具体措辞因厂商和 BIOS 版本而异。',
	'secureBoot.rebootBackLead': '重启回到 ATNAS。',
	'secureBoot.rebootBackBody':
		' systemd-boot 会在本次启动时自动注册已暂存的密钥（固件必须处于设置模式才会接受）。ATNAS 的引擎会自动检测到这一状态变化，本向导将进入注册后步骤。',
	'secureBoot.refreshStatus': '刷新状态',
	'secureBoot.abortStillPossible': '中止（仍可操作）',
	'secureBoot.abortCleanLead': '此时中止是干净的',
	'secureBoot.abortCleanBody':
		' —— 尚未对运行中的系统做任何改动。中止只会移除 Nix overlay。',
	'secureBoot.abortPossibleLead': '仍可中止',
	'secureBoot.abortPossibleBody':
		' —— 重建已经执行，但中止加下次重启在软件层面仍然完全可以回退。等你在设置模式下重启之后，固件层面的提交就无法撤销了。',
	'secureBoot.enforcingLead': '安全启动现已强制生效。',
	'secureBoot.enforcingBody':
		' 固件已接受 ATNAS 的平台密钥。此后每次启动都会加载 lanzaboote 签名的内核 + initrd；未签名的引导产物（memtest、救援镜像等）将无法启动，除非你再次在固件中关闭安全启动。',
	'secureBoot.rebindTitle': '重新绑定 TPM 密封的文件系统',
	'secureBoot.rebindBodyLead':
		'安全启动的启用改变了固件的 PCR-7 读数。按旧读数密封的文件系统在绑定到新读数之前无法自动解锁。请前往',
	'secureBoot.rebindLink': '文件系统',
	'secureBoot.rebindBodyMid': '页面，在每一行上点击',
	'secureBoot.rebindBind': '绑定到 TPM',
	'secureBoot.rebindBodyTail': '：',
	'secureBoot.noRebind': '本机没有需要重新绑定的 TPM 密封文件系统。',
	'secureBoot.markComplete': '标记注册完成',
	'secureBoot.markCompleteBody': '标记完成只是关闭此向导。之后仍可在文件系统页面重新执行上述绑定操作。',
	'secureBoot.manualTitle': '手动取消注册（如需回退）',
	'secureBoot.manualIntro':
		'目前还没有一键取消注册 —— 引擎可以回退 Nix 一侧，但无法代替你关闭固件中的安全启动（这一步本质上需要物理操作或 IPMI）。回退步骤：',
	'secureBoot.manualDisableLead': '在固件中关闭安全启动。',
	'secureBoot.manualDisableBody':
		' BIOS / UEFI 设置 → Secure Boot → Disabled。在 Proxmox 虚拟机中，请在其 BIOS 配置里切换。对于出厂自带厂商 PK 的实体机器，也可以改用「重置为设置模式」/「清除安全启动密钥」，这样固件之后仍可重新注册。',
	'secureBoot.manualDropLead': '删除 overlay 与状态文件',
	'secureBoot.manualDropTail': '（在终端中执行）：',
	'secureBoot.manualRebuildLead': '重建：',
	'secureBoot.manualRebuildBodyLead': '这会把 ',
	'secureBoot.manualRebuildBodyTail': ' 重新置为 false，禁用 lanzaboote，恢复普通的 systemd-boot。',
	'secureBoot.manualRebindLead': '重新绑定所有 TPM 密封的文件系统。',
	'secureBoot.manualRebindBodyLead': ' 关闭安全启动会让 PCR-7 再次变化，因此现有的 ',
	'secureBoot.manualRebindBodyMid': ' blob 会第二次失效 —— 修复方式与注册后相同，在 /filesystems 的每一行点击 ',
	'secureBoot.manualRebindBodyTail': '。',
	'secureBoot.completeOn': '安全启动注册已于 {date} 完成。',
	'secureBoot.stepsSupermicro':
		'重启，开机自检时按 DEL（或使用 IPMI iKVM）。Security → Secure Boot → Erase All Secure Boot Settings。保存并退出。',
	'secureBoot.stepsAsrock':
		'重启，开机自检时按 DEL。Security → Secure Boot → Key Management → Reset to Setup Mode。保存并退出。',
	'secureBoot.stepsAsus':
		'重启，开机自检时按 DEL，按 F7 进入高级模式。Boot → Secure Boot → Key Management → Clear Secure Boot Keys。保存并退出。',
	'secureBoot.stepsGigabyte':
		'重启，开机自检时按 DEL。Boot → Secure Boot → PK Management → Delete PK。保存并退出。',
	'secureBoot.stepsLenovo':
		'重启，开机自检时按 F1。Security → Secure Boot → Reset to Setup Mode。保存并退出。',
	'secureBoot.stepsFramework':
		'重启，开机自检时按 F2。Security → Erase all Secure Boot Settings。保存并退出。（部分 Framework 批次的实现有缺陷 —— 若不生效，请分别清除 PK、KEK 和 db。）',
	'secureBoot.stepsDell':
		'重启，开机自检时按 F2。System Security → Secure Boot → Custom Mode → Delete PK。保存并退出。',
	'secureBoot.stepsHpe':
		'重启，开机自检时按 F9。System Configuration → BIOS/Platform → Secure Boot → Reset to Setup Mode。保存并退出。'
};

export const en: Catalog = {
	...enHardware,
	...enUps,
	...enServices,
	...enUpdate,
	...enLogs,
	...enSecureBoot
};

export const zhCN: Catalog = {
	...zhHardware,
	...zhUps,
	...zhServices,
	...zhUpdate,
	...zhLogs,
	...zhSecureBoot
};
