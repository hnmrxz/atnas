<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		fallbackName: string;
		guestOk: boolean;
		readOnly: boolean;
		validUsers: string[];
		timeMachine?: boolean;
		maxSizeGib?: number | null;
	}
	let { name, fallbackName, guestOk, readOnly, validUsers, timeMachine = false, maxSizeGib = null }: Props = $props();
</script>

<span class="text-muted-foreground">{i18n.t('sharing.smb.shareName')}</span>
<span>{name || fallbackName}</span>
{#if timeMachine}
	<span class="text-muted-foreground">Time Machine</span>
	<span>{maxSizeGib ? i18n.t('sharing.smb.reviewEnabledMax', { size: maxSizeGib }) : i18n.t('sharing.panel.enabled')}</span>
{/if}
{#if guestOk}
	<span class="text-muted-foreground">{i18n.t('sharing.smb.reviewGuests')}</span>
	<span>{i18n.t('sharing.smb.reviewGuestsAllowed')}</span>
{/if}
{#if readOnly}
	<span class="text-muted-foreground">{i18n.t('sharing.smb.colAccess')}</span>
	<span>{i18n.t('sharing.smb.readOnly')}</span>
{/if}
<span class="text-muted-foreground">{i18n.t('sharing.smb.allowedUsers')}</span>
<span>{validUsers.length > 0 ? validUsers.join(', ') : i18n.t('sharing.smb.allAuthenticated')}</span>
