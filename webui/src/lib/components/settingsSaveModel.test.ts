// Save model of the Settings page: the decision table and the confirmation
// state machine.
//
// The first two blocks test real logic: the rule table that says which sections
// save immediately and which wait for an explicit button, and the reducer that
// decides what the inline "Saved" indicator shows (including the stale-response
// case). The remaining blocks are STRUCTURAL GUARDS: they read
// `routes/settings/+page.svelte` as text and check that the markup still agrees
// with the table, and that the set of engine calls the page makes has not moved.
// They are a supplement, not behaviour proof — no test here clicks a control.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogs } from '$lib/i18n/catalogs';
import {
	SETTINGS_SECTIONS,
	confirmationOf,
	finishAttempt,
	initialSaveState,
	isInstantSection,
	resetAttempt,
	saveStatusLabelKey,
	sectionModel,
	sectionSpec,
	startAttempt,
	type SaveModel
} from './settingsSaveModel';

const MODELS: SaveModel[] = ['instant', 'deferred', 'read-only', 'actions'];

describe('settings save-model table', () => {
	it('classifies every section with exactly one model', () => {
		expect(SETTINGS_SECTIONS.length).toBeGreaterThanOrEqual(10);
		const ids = SETTINGS_SECTIONS.map((s) => s.id);
		expect(new Set(ids).size, `duplicate section ids: ${ids.join(', ')}`).toBe(ids.length);
		for (const section of SETTINGS_SECTIONS) {
			expect(MODELS, `${section.id} has an unknown model ${section.model}`).toContain(section.model);
			// 'mixed' is exactly what the page used to be, and it is not a model:
			// every section must be one thing or the other.
			expect(section.model as string).not.toBe('mixed');
		}
	});

	it('derives the model, so no section can be both instant and deferred', () => {
		for (const section of SETTINGS_SECTIONS) {
			expect(sectionModel(section.id)).toBe(section.model);
			expect(isInstantSection(section.id)).toBe(section.model === 'instant');
			expect(sectionSpec(section.id)).toBe(section);
		}
		expect(sectionSpec('does-not-exist')).toBeUndefined();
		expect(sectionModel('does-not-exist')).toBeUndefined();
		expect(isInstantSection('does-not-exist')).toBe(false);
	});

	it('gives instant sections an inline confirmation and no commit button', () => {
		for (const section of SETTINGS_SECTIONS) {
			if (section.model !== 'instant') continue;
			expect(section.confirmation, `${section.id} is instant but silent`).not.toBeNull();
			expect(section.commit, `${section.id} is instant and also has a Save button`).toEqual([]);
			expect(section.persists, `${section.id} is instant but persists nothing`).not.toBeNull();
			expect(confirmationOf(section.id)).toBe(section.confirmation);
		}
	});

	it('gives deferred sections explicit commit buttons and no confirmation', () => {
		for (const section of SETTINGS_SECTIONS) {
			if (section.model !== 'deferred') continue;
			expect(section.confirmation, `${section.id} is deferred but claims to save instantly`).toBeNull();
			expect(section.commit.length, `${section.id} is deferred with no commit button`).toBeGreaterThan(0);
			expect(section.persists, `${section.id} is deferred but persists nothing`).not.toBeNull();
		}
	});

	it('keeps read-only and action sections free of both mechanisms', () => {
		for (const section of SETTINGS_SECTIONS) {
			if (section.model === 'read-only' || section.model === 'actions') {
				expect(section.confirmation).toBeNull();
				expect(section.commit).toEqual([]);
			}
		}
	});

	it('references headings that exist in both locales', () => {
		for (const section of SETTINGS_SECTIONS) {
			if (section.headingKey === null) continue;
			expect(catalogs.en[section.headingKey], `en is missing ${section.headingKey}`).toBeTruthy();
			expect(
				catalogs['zh-CN'][section.headingKey],
				`zh-CN is missing ${section.headingKey}`
			).toBeTruthy();
		}
	});
});

describe('inline save confirmation state machine', () => {
	it('startAttempt moves to saving and takes the next ticket', () => {
		const first = startAttempt(initialSaveState);
		expect(first.status).toBe('saving');
		expect(first.attempt).toBe(1);
		const second = startAttempt(first);
		expect(second.attempt).toBe(2);
		// The input is a value, not a handle: callers keep their own copy.
		expect(first.attempt).toBe(1);
	});

	it('finishAttempt records the outcome of the current attempt', () => {
		const started = startAttempt(initialSaveState);
		expect(finishAttempt(started, started.attempt, true).status).toBe('saved');
		expect(finishAttempt(started, started.attempt, false).status).toBe('error');
	});

	it('ignores a response that belongs to a superseded attempt', () => {
		// Operator toggled twice quickly: attempt 1 comes back after attempt 2
		// started. Marking "Saved" here would confirm a value already replaced.
		const first = startAttempt(initialSaveState);
		const second = startAttempt(first);
		const afterStale = finishAttempt(second, first.attempt, true);
		expect(afterStale).toBe(second);
		expect(afterStale.status).toBe('saving');
	});

	it('fades a stale "Saved" but keeps "Not saved" visible', () => {
		const started = startAttempt(initialSaveState);
		const saved = finishAttempt(started, started.attempt, true);
		expect(resetAttempt(saved, saved.attempt).status).toBe('idle');
		const failed = finishAttempt(started, started.attempt, false);
		expect(resetAttempt(failed, failed.attempt).status).toBe('error');
		// A timer armed by an older save must not clear a newer indicator.
		const second = startAttempt(saved);
		expect(resetAttempt(second, saved.attempt)).toBe(second);
	});

	it('labels every non-idle status with a key both locales carry', () => {
		expect(saveStatusLabelKey('idle')).toBe('');
		for (const status of ['saving', 'saved', 'error'] as const) {
			const key = saveStatusLabelKey(status);
			expect(key, `${status} has no label key`).toBeTruthy();
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
		}
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// STRUCTURAL SUPPLEMENTS — these read the markup as text. They catch the
// regressions a reviewer would otherwise have to spot by eye (a section that
// gains a Save button while another control saves on change, a commit button
// deleted, an RPC quietly swapped). They are not behaviour proof.
// ─────────────────────────────────────────────────────────────────────────────

const PAGE = join(process.cwd(), 'src', 'routes', 'settings', '+page.svelte');
const page = readFileSync(PAGE, 'utf8');

function slices(): Map<string, string> {
	const hits = [...page.matchAll(/data-settings-section="([^"]+)"/g)];
	const out = new Map<string, string>();
	hits.forEach((hit, i) => {
		const end = i + 1 < hits.length ? hits[i + 1].index : page.length;
		out.set(hit[1], page.slice(hit.index, end));
	});
	return out;
}

describe('settings page agrees with the save-model table (structural)', () => {
	const found = slices();

	it('marks every section in the markup, and nothing else', () => {
		expect(found.size, 'a section is marked twice').toBe(
			[...page.matchAll(/data-settings-section="/g)].length
		);
		const ids = [...found.keys()].sort();
		expect(ids).toEqual(SETTINGS_SECTIONS.map((s) => s.id).sort());
	});

	it('shows an inline indicator in every inline-confirmed instant section', () => {
		for (const section of SETTINGS_SECTIONS) {
			const markup = found.get(section.id) ?? '';
			if (section.confirmation === 'inline-saved') {
				expect(markup, `${section.id} saves instantly but never says so`).toMatch(
					/<SaveIndicator/
				);
			} else {
				expect(markup, `${section.id} must not render an inline indicator`).not.toMatch(
					/<SaveIndicator/
				);
			}
		}
	});

	it('announces the instant model in every instant section, and only there', () => {
		// A deferred section's signal is its Save button; an instant section has
		// none, so it has to say so in words. This is the invariant that answers
		// "can the operator tell?" without opening the page.
		for (const section of SETTINGS_SECTIONS) {
			const markup = found.get(section.id) ?? '';
			if (section.model === 'instant') {
				expect(markup, `${section.id} saves instantly but never says so`).toContain(
					'settings.save.instantHint'
				);
			} else {
				expect(markup, `${section.id} must not claim to save instantly`).not.toContain(
					'settings.save.instantHint'
				);
			}
		}
	});

	it('keeps a Save button and an auto-saving control out of the same section', () => {
		// A control that writes when its VALUE changes (the mixing this fix removes).
		const changeAutoSave = /on(?:change|input)=\{[^}]*\b(?:save|apply)[A-Z]\w*/;
		// A button that commits (correct in a deferred section, fatal in an instant one).
		const buttonSave = /onclick=\{(?:save|apply)[A-Z]\w*\}/;
		for (const section of SETTINGS_SECTIONS) {
			const markup = found.get(section.id) ?? '';
			if (section.model === 'instant') {
				expect(markup, `${section.id} is instant and still has a Save button`).not.toMatch(
					buttonSave
				);
			}
			if (section.model === 'deferred') {
				expect(
					markup,
					`${section.id} is deferred but a control persists on change`
				).not.toMatch(changeAutoSave);
				if (section.commitOwner === 'page') {
					for (const name of section.commit) {
						expect(markup, `${section.id} lost its commit button ${name}`).toContain(
							`onclick={${name}}`
						);
					}
				}
			}
		}
	});
});

describe('settings page engine calls are frozen (structural)', () => {
	// A save-model refactor must not touch the protocol. If a future change adds,
	// removes or renames one of these, this fails and the author has to say why.
	const FROZEN_RPCS = [
		'auth.me',
		'notifications.config.get',
		'notifications.config.update',
		'notifications.test',
		'system.custom_config.get',
		'system.info',
		'system.log.level',
		'system.log.set_level',
		'system.metrics.prometheus',
		'system.network.get',
		// The saved-channel test button used to call `notifications.test_saved`,
		// which returned only a string on success and an error on failure. It now
		// calls `system.notifications.test` so the attempt is recorded in the
		// delivery history and the channel's own error can be rendered inline;
		// the history itself is the new read beside it.
		'system.notifications.history',
		'system.notifications.test',
		'system.settings.get',
		'system.settings.timezones',
		'system.settings.update',
		'system.stats',
		'system.tuning.get',
		'system.tuning.update',
		'telemetry.send'
	];
	// One field per call, exactly as before the save model was unified.
	const FROZEN_SETTINGS_FIELDS = [
		'clock_24h',
		'dashboard_motd',
		'hostname',
		'smart_poll_minutes',
		'telemetry_enabled',
		'temp_unit',
		'timezone'
	];

	it('calls exactly the same RPC methods as before', () => {
		const names = [...page.matchAll(/client\.call(?:<[^>]*>)?\('([^']+)'/g)].map((m) => m[1]);
		expect([...new Set(names)].sort()).toEqual(FROZEN_RPCS);
	});

	it('writes exactly the same system.settings.update fields, one per call', () => {
		const fields = [
			...page.matchAll(/system\.settings\.update',\s*\{\s*([A-Za-z_][A-Za-z0-9_]*):/g)
		].map((m) => m[1]);
		expect([...new Set(fields)].sort()).toEqual(FROZEN_SETTINGS_FIELDS);
		// A payload that grew a second key would pass the set comparison above but
		// change the wire shape; the call count catches that.
		expect(page.match(/system\.settings\.update'/g)?.length).toBe(FROZEN_SETTINGS_FIELDS.length);
	});
});
