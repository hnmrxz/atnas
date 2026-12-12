<script lang="ts">
	import { Card, CardContent } from '$lib/components/ui/card';
	import { CircleHelp } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';

	/**
	 * Glossary entries carry catalog KEYS, never resolved text. This array is
	 * module-level, so `i18n.t('...')` here would be evaluated once at import
	 * and freeze the language for the rest of the session (atnas/I18N.md §4.2).
	 * Everything is therefore resolved at render time in the template, which
	 * also makes the page re-render when the operator switches language.
	 */
	type Entry = { id: string; termKey: string; summaryKey: string; detailKey?: string };
	type Section = { titleKey: string; entries: Entry[] };

	/** The three catalog keys of one glossary entry, derived from its slug. */
	function entry(id: string, withDetail = true): Entry {
		return {
			id,
			termKey: `help.${id}.term`,
			summaryKey: `help.${id}.summary`,
			...(withDetail ? { detailKey: `help.${id}.detail` } : {}),
		};
	}

	const sections: Section[] = [
		{
			titleKey: 'help.section.gettingStarted',
			entries: [entry('filesystem'), entry('subvolume'), entry('share'), entry('snapshot')],
		},
		{
			titleKey: 'help.section.sharingProtocols',
			entries: [
				entry('nfs'),
				entry('smb'),
				entry('iscsi'),
				entry('nvmeof'),
				entry('rdma'),
				entry('roce'),
				entry('infiniband'),
				entry('iser'),
				entry('iscsiPortal'),
				entry('timeMachine'),
				entry('guestShare'),
			],
		},
		{
			titleKey: 'help.section.storageConcepts',
			entries: [
				entry('quota'),
				entry('replication'),
				entry('compression'),
				entry('tiering'),
				entry('scrub'),
				entry('reconcile'),
				entry('evacuate'),
				entry('fsck'),
				entry('copyGc'),
				entry('erasureCoding'),
				entry('encryption'),
			],
		},
		{
			titleKey: 'help.section.diskManagement',
			entries: [entry('diskDevice'), entry('partition'), entry('wipe'), entry('durability')],
		},
		{
			titleKey: 'help.section.systemUpdates',
			entries: [entry('nixos'), entry('generation'), entry('firmware')],
		},
		{
			titleKey: 'help.section.appsVirtualization',
			entries: [
				entry('vm'),
				entry('app'),
				entry('docker'),
				entry('dockerCompose'),
				entry('managedStartup'),
				entry('allowUnsafe'),
				entry('networkBridge'),
				entry('ingress'),
			],
		},
		{
			titleKey: 'help.section.networkingServices',
			entries: [
				entry('ssh'),
				entry('avahi'),
				entry('smart'),
				entry('terminal'),
				entry('caddy'),
				entry('acme'),
				entry('tailscale'),
				entry('ups'),
				entry('firewall'),
			],
		},
		{
			titleKey: 'help.section.securityAccess',
			entries: [
				entry('accessControl'),
				entry('token'),
				entry('api'),
				entry('sso'),
				entry('auditLog'),
				entry('webauthn'),
				entry('tpm2'),
				entry('pcr'),
				entry('secureBoot'),
				entry('setupMode'),
				entry('measuredUki'),
				entry('lanzaboote'),
				entry('sbctl'),
			],
		},
		{
			titleKey: 'help.section.directory',
			entries: [
				entry('activeDirectory'),
				entry('domainController'),
				entry('domainJoin'),
				entry('kerberos'),
				entry('realm'),
			],
		},
		{
			titleKey: 'help.section.backup',
			entries: [entry('backupProfile'), entry('retention'), entry('restore')],
		},
		{
			titleKey: 'help.section.whichProtocol',
			entries: [
				entry('faqSmb', false),
				entry('faqNfs', false),
				entry('faqBlock', false),
				entry('faqKubernetes', false),
				entry('faqMedia', false),
				entry('faqAd', false),
				entry('faqTimeMachine', false),
				entry('faqGuest', false),
				entry('faqUnsure', false),
			],
		},
	];

	let expandedId = $state<string | null>(null);

	function toggle(id: string) {
		expandedId = expandedId === id ? null : id;
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.help')}</h1>


<div class="space-y-6">
	<div>
		<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('help.subtitle')}</p>
	</div>

	{#each sections as section}
		<div>
			<h2 class="mb-3 text-lg font-semibold">{i18n.t(section.titleKey)}</h2>
			<div class="space-y-1.5">
				{#each section.entries as item}
					{@const hasDetail = !!item.detailKey}
					<Card class="overflow-hidden">
						<button
							class="w-full text-left px-4 py-3 flex items-start gap-3 {hasDetail ? 'cursor-pointer hover:bg-accent/50' : 'cursor-default'} transition-colors"
							onclick={() => hasDetail && toggle(item.id)}
						>
							<div class="flex-1 min-w-0">
								<span class="font-medium">{i18n.t(item.termKey)}</span>
								<span class="ml-2 text-sm text-muted-foreground">{i18n.t(item.summaryKey)}</span>
							</div>
							{#if hasDetail}
								<span class="text-xs text-muted-foreground mt-1 shrink-0">{expandedId === item.id ? '−' : '+'}</span>
							{/if}
						</button>
						{#if expandedId === item.id && item.detailKey}
							<div class="border-t border-border bg-secondary/20 px-4 py-3 text-sm leading-relaxed text-muted-foreground">
								{i18n.t(item.detailKey)}
							</div>
						{/if}
					</Card>
				{/each}
			</div>
		</div>
	{/each}
</div>
