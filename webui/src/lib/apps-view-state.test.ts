import { describe, expect, it } from 'vitest';
import {
	appCardId,
	appdataLocation,
	createAppsViewState,
	dataLocations,
	emptyWizard,
	installedStrip,
	mergeDeployLine,
	openWizard,
	closeWizard,
	wizardBack,
	wizardBusy,
	wizardCanAdvance,
	wizardFinish,
	wizardNext,
	wizardStartProgress,
	wizardStepIndex,
	wizardStepLabelKey,
	wizardSteps,
	wizardTemplateId,
	type AppsViewState
} from './apps-view-state';

/**
 * These tests cover the PURE state module only. Nothing here claims anything
 * about rendering, focus, scroll position or clicks: vitest in this repo is Node
 * with no DOM, so browser behaviour is the browser gate's business (DESKTOP.md
 * §5). What is asserted is the part that a unit test can actually prove — that
 * two instances cannot see each other's state, and that the wizard's step
 * machine has exactly one answer per (state, facts).
 */

describe('per-instance view state', () => {
	it('two instances share no mutable state', () => {
		const a = createAppsViewState();
		const b = createAppsViewState();

		a.search = 'jelly';
		a.category = 'media';
		a.tab = 'runtime';
		a.selectedApp = 'jellyfin';
		a.scrollTo = 'jellyfin';
		openWizard(a, { source: 'image' });
		wizardStartProgress(a.wizard);

		expect(b.search).toBe('');
		expect(b.category).toBe('all');
		expect(b.tab).toBe('catalogue');
		expect(b.selectedApp).toBeNull();
		expect(b.scrollTo).toBeNull();
		expect(b.wizard.open).toBe(false);
		expect(b.wizard.phase).toBe('idle');
		expect(b.wizard.source).toBe('template');
		// The nested objects are distinct references, not a shared template.
		expect(a.wizard).not.toBe(b.wizard);
	});

	it('mutating one instance after a wizard step does not move the other', () => {
		const a = createAppsViewState();
		const b = createAppsViewState();
		openWizard(a);
		openWizard(b);

		expect(wizardNext(a.wizard)).toBe(true);
		expect(a.wizard.step).toBe('configure');
		expect(b.wizard.step).toBe('source');
	});

	it('seeds the drawer selection from the deep link without touching search', () => {
		const state = createAppsViewState({ app: 'nextcloud', template: 'seafile' });
		expect(state.selectedApp).toBe('nextcloud');
		expect(state.search).toBe('');
		// The template half is the view's job (it needs the async library first).
		expect(wizardTemplateId(state.wizard)).toBeNull();
	});

	it('treats a blank deep-link app as no selection', () => {
		expect(createAppsViewState({ app: '   ' }).selectedApp).toBeNull();
	});
});

describe('wizard step machine', () => {
	it('install mode starts at the source step', () => {
		const state = createAppsViewState();
		openWizard(state);
		expect(state.wizard.open).toBe(true);
		expect(state.wizard.mode).toBe('install');
		expect(state.wizard.step).toBe('source');
		expect(wizardSteps(state.wizard)).toEqual(['source', 'configure', 'review', 'progress']);
	});

	it('a gallery click enters at configure with the template already chosen', () => {
		const state = createAppsViewState();
		openWizard(state, { source: 'template', templateId: 'jellyfin' });
		expect(state.wizard.step).toBe('configure');
		expect(wizardTemplateId(state.wizard)).toBe('jellyfin');
	});

	it('edit mode has no source step at all', () => {
		const state = createAppsViewState();
		openWizard(state, { mode: 'edit', source: 'image' });
		expect(state.wizard.step).toBe('configure');
		expect(wizardSteps(state.wizard)).toEqual(['configure', 'review', 'progress']);
	});

	it('walks forward one step at a time and stops before progress', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		expect(wizardNext(wizard)).toBe(true);
		expect(wizard.step).toBe('configure');
		expect(wizardNext(wizard)).toBe(true);
		expect(wizard.step).toBe('review');
		// `progress` is entered by SUBMITTING, never by pressing Continue.
		expect(wizardNext(wizard)).toBe(false);
		expect(wizard.step).toBe('review');
	});

	it('walks back and refuses to leave a running deploy', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		wizard.step = 'review';
		expect(wizardBack(wizard)).toBe(true);
		expect(wizard.step).toBe('configure');

		wizardStartProgress(wizard);
		expect(wizard.step).toBe('progress');
		expect(wizardBusy(wizard)).toBe(true);
		expect(wizardBack(wizard)).toBe(false);
		expect(wizard.step).toBe('progress');
	});

	it('cannot go back from the first step', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		expect(wizardBack(wizard)).toBe(false);
		expect(wizard.step).toBe('source');
	});

	it('records a terminal phase exactly once', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		wizardStartProgress(wizard);
		wizardFinish(wizard, true);
		expect(wizard.phase).toBe('done');
		expect(wizardBusy(wizard)).toBe(false);

		const failed = emptyWizard();
		failed.open = true;
		wizardStartProgress(failed);
		wizardFinish(failed, false);
		expect(failed.phase).toBe('error');
	});

	it('closing forgets the template and the mode', () => {
		const state = createAppsViewState();
		openWizard(state, { mode: 'edit', source: 'compose', templateId: 'gitea' });
		closeWizard(state);
		expect(state.wizard.open).toBe(false);
		expect(state.wizard.mode).toBe('install');
		expect(state.wizard.templateId).toBeNull();
		expect(state.wizard.step).toBe('source');
	});

	it('canAdvance is one answer per step, decided by facts', () => {
		const wizard = emptyWizard();
		wizard.open = true;

		// Source step: the chosen source is the gate, the form is not.
		expect(wizardCanAdvance(wizard, { sourceChosen: false, formValid: true, submittable: true })).toBe(false);
		expect(wizardCanAdvance(wizard, { sourceChosen: true, formValid: false, submittable: false })).toBe(true);

		wizard.step = 'configure';
		expect(wizardCanAdvance(wizard, { sourceChosen: true, formValid: false, submittable: true })).toBe(false);
		expect(wizardCanAdvance(wizard, { sourceChosen: true, formValid: true, submittable: false })).toBe(true);

		wizard.step = 'review';
		expect(wizardCanAdvance(wizard, { sourceChosen: true, formValid: true, submittable: false })).toBe(false);
		expect(wizardCanAdvance(wizard, { sourceChosen: false, formValid: false, submittable: true })).toBe(true);

		// Nothing advances out of progress.
		wizard.step = 'progress';
		expect(wizardCanAdvance(wizard, { sourceChosen: true, formValid: true, submittable: true })).toBe(false);
	});

	it('reports the step index and a label key for every step', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		expect(wizardStepIndex(wizard)).toBe(0);
		wizard.step = 'progress';
		expect(wizardStepIndex(wizard)).toBe(3);

		for (const step of wizardSteps(wizard)) {
			expect(wizardStepLabelKey(step)).toMatch(/^apps\.wizard\./);
		}
	});

	it('keeps the step list stable while a template is chosen mid-flight', () => {
		const wizard = emptyWizard();
		wizard.open = true;
		const before = wizardSteps(wizard);
		wizard.templateId = 'memos';
		expect(wizardSteps(wizard)).toEqual(before);
		expect(wizardStepIndex(wizard)).toBe(0);
	});

	it('normalises a blank template id to null', () => {
		expect(wizardTemplateId({ ...emptyWizard(), templateId: '  ' })).toBeNull();
	});
});

describe('installed strip', () => {
	const apps = [{ name: 'syncthing' }, { name: 'jellyfin' }, { name: 'adguard-home' }];

	it('sorts by name so a container restart cannot reshuffle the strip', () => {
		expect(installedStrip(apps).all).toEqual(['adguard-home', 'jellyfin', 'syncthing']);
	});

	it('narrows with the search box but remembers the total', () => {
		const strip = installedStrip(apps, 'JE');
		expect(strip.shown).toEqual(['jellyfin']);
		expect(strip.total).toBe(3);
	});

	it('reports an empty match rather than silently showing everything', () => {
		const strip = installedStrip(apps, 'nomatch');
		expect(strip.shown).toEqual([]);
		expect(strip.total).toBe(3);
	});

	it('ignores blank entries and blank names', () => {
		expect(installedStrip([{ name: 'a' }, { name: '  ' }], '   ')).toEqual({
			all: ['a'],
			shown: ['a'],
			total: 1
		});
	});
});

describe('deploy log merging', () => {
	it('appends an unrelated line', () => {
		const log = mergeDeployLine([], 'Pulling 3 images');
		expect(log).toEqual(['Pulling 3 images']);
	});

	it('replaces the previous tick of the same layer and action', () => {
		const first = mergeDeployLine([], 'abcdef123456 Downloading 10%');
		const second = mergeDeployLine(first, 'abcdef123456 Downloading 45%');
		expect(second).toEqual(['abcdef123456 Downloading 45%']);
	});

	it('keeps a different action on the same layer', () => {
		const first = mergeDeployLine([], 'abcdef123456 Downloading 100%');
		const second = mergeDeployLine(first, 'abcdef123456 Extracting 10%');
		expect(second).toHaveLength(2);
	});

	it('keeps the same action on a different layer', () => {
		const first = mergeDeployLine([], 'abcdef123456 Downloading 10%');
		const second = mergeDeployLine(first, 'ffffffffffff Downloading 10%');
		expect(second).toHaveLength(2);
	});

	it('does not mutate the array it was given', () => {
		const log = ['abcdef123456 Downloading 10%'];
		mergeDeployLine(log, 'abcdef123456 Downloading 20%');
		expect(log).toEqual(['abcdef123456 Downloading 10%']);
	});
});

describe('identities and data locations', () => {
	it('builds a DOM id that cannot collide with a page element', () => {
		expect(appCardId('jellyfin')).toBe('installed-app-jellyfin');
		expect(appCardId('a b/c')).toBe('installed-app-a-b-c');
		expect(appCardId('__proto__')).toBe('installed-app-__proto__');
	});

	it('names unique bind sources and skips Docker-managed volumes', () => {
		const locations = dataLocations([
			{ host_path: '/fs/tank/apps/jellyfin/config', mount_path: '/config' },
			{ host_path: '/fs/tank/apps/jellyfin/config', mount_path: '/config2' },
			{ host_path: '', mount_path: '/cache' },
			{ host_path: '  ', mount_path: '/cache2' }
		]);
		expect(locations).toEqual(['/fs/tank/apps/jellyfin/config']);
	});

	it('has nothing to name when the app has no bind mounts', () => {
		expect(dataLocations(null)).toEqual([]);
		expect(dataLocations([])).toEqual([]);
	});

	it('names the appdata root only when it resolves', () => {
		expect(appdataLocation('/fs/tank/appdata')).toBe('/fs/tank/appdata');
		expect(appdataLocation('')).toBeNull();
		expect(appdataLocation(undefined)).toBeNull();
	});
});

// A compile-time check that the exported state type is the one the view stores.
const _stateCheck: AppsViewState = createAppsViewState();
void _stateCheck;
