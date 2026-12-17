import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const photos = readFileSync(join(src, 'lib', 'components', 'photos', 'PhotosView.svelte'), 'utf8');
const backup = readFileSync(join(src, 'lib', 'components', 'photos', 'PhotoBackupPanel.svelte'), 'utf8');
const catalogs = [
	readFileSync(join(src, 'lib', 'i18n', 'catalogs', 'pages.ts'), 'utf8'),
	readFileSync(join(src, 'lib', 'i18n', 'catalogs', 'photo-backup.ts'), 'utf8')
].join('\n');

describe('v3.5 Photos path recovery and foreground-only messaging', () => {
	it('offers Choose folder, Retry and Open Filesystems when the scan root is unavailable', () => {
		const start = photos.indexOf('{#if fatalError}');
		const end = photos.indexOf('{:else if loading', start);
		const block = photos.slice(start, end);
		expect(block).toContain('onclick={() => (view.pickerOpen = true)}');
		expect(block).toContain("i18n.t('photos.chooseFolder')");
		expect(block).toContain('onclick={() => void runScan()}');
		expect(block).toContain('href="/filesystems"');
		expect(block).toContain("i18n.t('photos.error.openFilesystems')");
		expect(catalogs.match(/'photos\.error\.openFilesystems'/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
	});

	it('states that phone backup is foreground-only and never advertises background upload', () => {
		expect(backup).toContain("i18n.t('photoBackup.foregroundOnly')");
		expect(backup).toContain("i18n.t('photoBackup.error.repickRequired')");
		expect(catalogs).toContain("'photoBackup.foregroundOnly'");
		expect(catalogs).toContain('Only runs while this tab is open and in front.');
		expect(catalogs).toContain('Not implemented: background upload, automatic camera-roll sync, native app.');
	});
});
