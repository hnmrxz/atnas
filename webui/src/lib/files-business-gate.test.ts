import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(process.cwd(), '..');
const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8');
const WORKFLOW = read('.github', 'workflows', 'browser-e2e.yml');
const INTERACTIONS = read('atnas', 'scripts', 'smoke-interactions.mjs');
const BUSINESS = read('atnas', 'scripts', 'smoke-files-business.mjs');

function flowBody(name: string): string {
	const start = INTERACTIONS.indexOf(`runFlow('${name}'`);
	expect(start, `${name} flow is missing`).toBeGreaterThan(-1);
	const end = INTERACTIONS.indexOf('\n\tawait runFlow(', start + 10);
	return INTERACTIONS.slice(start, end === -1 ? undefined : end);
}

describe('v3.5 Files business acceptance gate (P0)', () => {
	it('provisions a unique real /fs directory per run and removes it afterwards', () => {
		expect(WORKFLOW).toContain('Prepare isolated Files fixture directory');
		expect(WORKFLOW).toContain('E2E_FILES_DIR="atnas-e2e-fixture"');
		expect(WORKFLOW).toContain('sudo rm -rf "/fs/$E2E_FILES_DIR"');
		expect(WORKFLOW).toContain('sudo mkdir -p "/fs/$E2E_FILES_DIR"');
		expect(WORKFLOW).toContain('smoke-files-business.mjs');
		expect(WORKFLOW).toContain('--dir "$ATNAS_E2E_FILES_DIR"');
		expect(WORKFLOW).toContain('sudo rm -rf "/fs/$ATNAS_E2E_FILES_DIR"');
		expect(WORKFLOW).toContain('Freeze isolated Files fixture metadata for the visual baseline');
		expect(WORKFLOW).toContain("sudo touch -d '2026-01-01 00:00:00 UTC' \"/fs/$ATNAS_E2E_FILES_DIR\"");
		expect(WORKFLOW.indexOf('Freeze isolated Files fixture metadata')).toBeLessThan(
			WORKFLOW.indexOf('Accessibility (axe, baseline ratchet)')
		);
	});

	it('never skips files-menu, files-view-toggle or delete-undo for missing files', () => {
		for (const name of ['files-menu', 'files-view-toggle', 'delete-undo']) {
			const body = flowBody(name);
			expect(body, `${name} must not skip`).not.toContain('flow.skip');
			expect(body, `${name} must assert a filesystem fixture`).toContain('a filesystem');
		}
		expect(flowBody('files-view-toggle')).toContain('button[aria-label="Grid view"]');
		expect(flowBody('files-view-toggle')).toContain('button[aria-label="List view"]');
	});

	it('covers the real Files business lifecycle through engine endpoints and cleans up', () => {
		for (const endpoint of [
			'/api/files/mkdir',
			'/api/files/upload',
			'/api/files/browse',
			'/api/files/content',
			'/api/files/chmod',
			'/api/files/rename',
			'/api/files/copy',
			'/api/files/archive',
			'/api/files/archive/extract',
			'/api/files/rename/batch',
			'/api/files/trash',
			'/api/files/trash/restore',
			'/api/files/trash/purge',
			'/api/files/jobs'
		]) {
			expect(BUSINESS, `missing ${endpoint}`).toContain(endpoint);
		}
		expect(BUSINESS).toContain('fixture root listing equals its baseline');
		expect(BUSINESS).toContain('permission refusal: traversal outside /fs is rejected');
		expect(BUSINESS).toContain('Undo/restore puts alpha.txt back');
	});
});
