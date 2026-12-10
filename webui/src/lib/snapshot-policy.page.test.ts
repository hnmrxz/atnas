import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import SnapshotsPage from '../routes/snapshots/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { MAX_DELETIONS_PER_RUN } from './snapshot-policy';

// Server-side rendering of the retention section on `/snapshots`.
//
// What this CAN prove: the section mounts in both locales with only translated
// copy, it does not claim "no policy" before the engine answered, it calls the
// methods the engine registers, its destructive path goes through the typed-name
// confirmation and writes `dry_run: false` explicitly, and every catalog key it
// uses exists in both locales.
//
// What this CANNOT prove, and a browser with a real appliance is still needed
// for: that the preview dialog lists a real plan, that the editor's number inputs
// bind, and that the confirmation dialog's typed value gates the call (that lives
// in `ConfirmDangerousDialog` and in the engine's own `dry_run` guard).

const PAGE = join(process.cwd(), 'src', 'routes', 'snapshots', '+page.svelte');

beforeEach(() => {
	i18n.set('en');
});

function page(): string {
	return render(SnapshotsPage).body;
}

describe('retention section: first paint, both locales', () => {
	it('renders the section heading, the explanation and both actions in English', () => {
		const body = page();
		expect(body).toContain('Snapshot retention');
		expect(body).toContain('Keep the last N snapshots of a subvolume');
		expect(body).toContain('Add policy');
		expect(body).toContain('Refresh');
	});

	it('renders the same section in Chinese without leaving English copy behind', () => {
		i18n.set('zh-CN');
		const body = page();
		expect(body).toContain('快照保留策略');
		expect(body).toContain('保留子卷最近的 N 个快照');
		expect(body).toContain('添加策略');
		expect(body).toContain('刷新');
		for (const english of [
			'Snapshot retention',
			'Keep the last N snapshots',
			'Add policy',
			'No retention policy yet',
			'Never applied',
			'Would be deleted'
		]) {
			expect(body, `zh-CN still renders "${english}"`).not.toContain(english);
		}
	});

	it('does not claim an empty policy list before the engine answered', () => {
		// "No retention policy yet" before `snapshot_policy.get` answered would be
		// a claim the operator cannot tell apart from a real empty result.
		const body = page();
		expect(body).not.toContain('No retention policy yet');
		expect(body).not.toContain('This permanently deletes');
		expect(body).not.toContain('Would be deleted');
	});

	it('asks for a filesystem first instead of pretending the section is ready', () => {
		const body = page();
		expect(body).toContain('Choose a filesystem to see its snapshots.');
		// The add button is disabled until a filesystem is chosen.
		expect(body).toMatch(/disabled[^>]*>[^<]*<svg[\s\S]{0,400}Add policy/);
	});
});

describe('retention section: wiring', () => {
	const source = readFileSync(PAGE, 'utf8');

	it('calls exactly the methods the engine registers', () => {
		for (const method of [
			'snapshot_policy.get',
			'snapshot_policy.set',
			'snapshot_policy.delete',
			'snapshot_policy.preview',
			'snapshot_policy.apply'
		]) {
			expect(source, method).toContain(`'${method}'`);
		}
	});

	it('previews before every apply, so the confirmation names the real count', () => {
		// `applyPolicy` computes the plan first and only then asks; a stale plan
		// must never be the number in the dialog. The third preview call refreshes
		// an open plan after the run, so it shows what is left.
		expect(source).toContain('applyConfirmMessage(');
		expect(source).toContain('confirmationExpected(');
		expect(source).toContain('confirmDangerous(');
		// One apply call site, and every preview call site is separate.
		expect(source.match(/'snapshot_policy\.apply'/g) ?? []).toHaveLength(1);
		expect(source.match(/'snapshot_policy\.preview'/g) ?? []).toHaveLength(3);
	});

	it('never sends dry_run: true and always asks to delete through applyBody', () => {
		// The engine treats an absent dry_run as a dry run; the only way the page
		// may ask for a deletion is `applyBody`, which writes `dry_run: false`.
		expect(source).not.toContain('dry_run: true');
		expect(source).toContain('applyBody(');
		expect(source).toContain('keyBody(');
		// The pure helper is where `dry_run: false` lives; assert it there too so a
		// page refactor cannot quietly inline the field.
		expect(source).not.toContain('dry_run:');
	});

	it('previews the saved policy, never an unsaved draft', () => {
		expect(source).toContain('draftMatchesPolicy(');
		expect(source).toContain('snapshots.policy.dirtyHint');
	});

	it('gates the mutation buttons on the page policy the navigation uses', () => {
		expect(source).toContain('canMutatePage(');
		expect(source).toContain("canMutatePage(role, 'snapshots', scoped)");
		expect(source).toContain('snapshots.policy.denied');
	});

	it('documents the per-run cap in the preview, not just in the engine', () => {
		expect(source).toContain('MAX_DELETIONS_PER_RUN');
		expect(source).toContain('snapshots.policy.previewOneRun');
		expect(MAX_DELETIONS_PER_RUN).toBe(64);
	});

	it('routes all copy through the catalog, and every key exists in both locales', () => {
		expect(source).toContain("i18n.t('snapshots.policy.");
		// Every translated key the section uses is a real catalog key in BOTH
		// locales, so a typo cannot ship as an untranslated English literal and a
		// one-sided addition cannot ship at all.
		const used = [...source.matchAll(/i18n\.t\('([^']+)'/g)]
			.map((match) => match[1])
			.filter((key) => key.startsWith('snapshots.policy.'));
		expect(used.length).toBeGreaterThan(10);
		for (const key of used) {
			expect(Object.keys(catalogs.en), key).toContain(key);
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
		}
		// And the whole policy fragment is translated in both locales.
		const fragment = Object.keys(catalogs.en).filter((key) =>
			key.startsWith('snapshots.policy.')
		);
		expect(fragment.length).toBeGreaterThan(40);
		for (const key of fragment) {
			expect(catalogs['zh-CN'][key], key).toBeTruthy();
		}
	});
});
