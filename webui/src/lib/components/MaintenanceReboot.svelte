<script lang="ts">
	import { onMount } from 'svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	let waiting = $state(false);
	onMount(() => {
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		const controller = new AbortController();
		async function poll() {
			try {
				const response = await fetch('/api/maintenance/status', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
				if (response.ok) {
					const status = await response.json();
					if (!disposed && status.maintenance === true && typeof status.boot_id === 'string' && status.boot_id) {
						window.location.reload();
						return;
					}
				}
			} catch { /* Expected while the NAS is rebooting. */ }
			if (!disposed) { waiting = true; timer = setTimeout(poll, 2000); }
		}
		void poll();
		return () => { disposed = true; clearTimeout(timer); controller.abort(); };
	});
</script>

<div class="absolute inset-0 z-50 flex items-center justify-center bg-background/95">
	<div class="max-w-lg space-y-4 p-6 text-center" role="status" aria-live="polite">
		<h2 class="text-lg font-semibold">{i18n.t('components.maintenanceReboot.title')}</h2>
		<p class="text-sm text-muted-foreground">{i18n.t('components.maintenanceReboot.statusLine', { state: waiting ? i18n.t('components.maintenanceReboot.waiting') : i18n.t('components.maintenanceReboot.requested') })}</p>
		<p class="text-sm text-muted-foreground">{i18n.t('components.maintenanceReboot.offline')}</p>
		<p class="text-sm text-muted-foreground">{i18n.t('components.maintenanceReboot.unreachable')}</p>
		<a href="/" class="inline-block text-sm underline">{i18n.t('components.maintenanceReboot.manualLink')}</a>
		<p class="text-sm">{i18n.t('components.maintenanceReboot.exitHint')} <code>sudo atnas-maintenance exit</code></p>
	</div>
</div>
