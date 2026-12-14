import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Z, Z_ORDER } from '$lib/z';

// The bug this pins (reported from an appliance running v0.1.4):
//
//   "卸载确认按钮无法点击，层级错误，侧栏变成最上层了"
//
// A confirmation opened from inside the app-detail drawer rendered UNDER the
// drawer's overlay, so its buttons could not be clicked. The drawer and the
// dialog primitives both default to z-50, and which one wins is DOM order — so
// every modal that can open while a drawer is open must paint at the PALETTE
// layer, which is explicitly above any drawer overlay.
//
// ConfirmDialog got this in #65; ConfirmDangerousDialog and UnlockFsDialog did
// not, which is the same defect waiting for a different entry point.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const MODAL_COMPONENTS = [
	'lib/components/ConfirmDialog.svelte',
	'lib/components/ConfirmDangerousDialog.svelte',
	'lib/components/UnlockFsDialog.svelte'
];

describe('modal layering above drawers', () => {
	it('the palette layer is above the drawer overlay', () => {
		const overlay = Z_ORDER.indexOf('overlay');
		const palette = Z_ORDER.indexOf('palette');
		expect(overlay).toBeGreaterThan(-1);
		expect(palette).toBeGreaterThan(overlay);
	});

	it('the drawer itself paints at the overlay layer', () => {
		const drawer = read('lib/components/ui/drawer/drawer.svelte');
		expect(drawer).toContain('Z.overlay');
		expect(drawer).not.toContain('Z.palette');
	});

	it('every modal that can open over a drawer uses the palette layer', () => {
		for (const path of MODAL_COMPONENTS) {
			const source = read(path);
			expect(source, `${path} does not use Z.palette`).toContain('Z.palette');
			expect(source, `${path} imports Z`).toContain("from '$lib/z'");
		}
	});
});
