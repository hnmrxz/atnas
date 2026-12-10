import type { Catalog } from './types';

/**
 * Validation and error messages produced by library code (not page templates).
 *
 * These render INSIDE already-translated forms, which makes them the most visible
 * remaining English: a Chinese user fills a Chinese form and gets an English
 * objection. Keys are grouped by the module that emits them.
 *
 * `{value}` carries the operator's own input (an address, a host entry) and stays
 * Latin in both locales.
 */
export const en: Catalog = {
	// ── lib/network.ts › CIDR + bare-address validation ──
	'validation.network.cidr.missingPrefix': 'Missing CIDR prefix — try "{value}"',
	'validation.network.cidr.prefixNotNumberV4': 'CIDR prefix must be a number 0-32',
	'validation.network.cidr.prefixOutOfRangeV4': 'CIDR prefix out of range (0-32)',
	'validation.network.cidr.prefixNotNumberV6': 'CIDR prefix must be a number 0-128',
	'validation.network.cidr.prefixOutOfRangeV6': 'CIDR prefix out of range (0-128)',
	'validation.network.invalidIPv4': 'Not a valid IPv4 address',
	'validation.network.invalidIPv6': 'Not a valid IPv6 address',
	'validation.network.bareNoCidr': 'Plain address only — no CIDR prefix here',

	// ── lib/network.ts › NFS export client host ──
	'validation.network.nfsHostInvalidChars':
		'Contains invalid characters (whitespace, quotes, parentheses, semicolons, commas, backslashes)',

	// ── lib/network.ts › listen address for an explicit family ──
	'validation.network.listenNoCidr': 'Listen address must be a bare address (no CIDR prefix)',
	'validation.network.listenInvalidIPv6': "'{value}' is not a valid IPv6 address",

	// ── lib/tls-dns-provider.svelte.ts › ACME DNS-01 provider ──
	'validation.dns.selectProvider': 'Select a DNS provider.',
	'validation.dns.enterCode': 'Enter a DNS provider code.'
};

export const zhCN: Catalog = {
	// ── lib/network.ts › CIDR + bare-address validation ──
	'validation.network.cidr.missingPrefix': '缺少 CIDR 前缀，例如 “{value}”',
	'validation.network.cidr.prefixNotNumberV4': 'CIDR 前缀必须是 0-32 之间的数字',
	'validation.network.cidr.prefixOutOfRangeV4': 'CIDR 前缀超出范围（0-32）',
	'validation.network.cidr.prefixNotNumberV6': 'CIDR 前缀必须是 0-128 之间的数字',
	'validation.network.cidr.prefixOutOfRangeV6': 'CIDR 前缀超出范围（0-128）',
	'validation.network.invalidIPv4': '不是有效的 IPv4 地址',
	'validation.network.invalidIPv6': '不是有效的 IPv6 地址',
	'validation.network.bareNoCidr': '此处只能填写裸地址，不能带 CIDR 前缀',

	// ── lib/network.ts › NFS export client host ──
	'validation.network.nfsHostInvalidChars': '包含无效字符（空白、引号、括号、分号、逗号、反斜杠）',

	// ── lib/network.ts › listen address for an explicit family ──
	'validation.network.listenNoCidr': '监听地址必须是裸地址，不能带 CIDR 前缀',
	'validation.network.listenInvalidIPv6': '“{value}” 不是有效的 IPv6 地址',

	// ── lib/tls-dns-provider.svelte.ts › ACME DNS-01 provider ──
	'validation.dns.selectProvider': '请选择 DNS 服务商。',
	'validation.dns.enterCode': '请输入 DNS 服务商代码。'
};
