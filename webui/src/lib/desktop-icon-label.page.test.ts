import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Structural gate for the desktop icon label (V2 in
// docs/desktop-consolidation-plan.md).
//
// The icons live in a 5.5rem column. With a single truncated line, "Storage
// Analyzer" and "Access Control" both rendered as "Storage A…" — the one piece
// of text that tells two apps apart. Two lines plus the full label as `title`
// fixes it without adding copy (the title is the nav label the icon already
// receives, not a new string), and this test keeps it that way: a later
// `truncate` would silently bring the ellipsis back.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const ICON = read('lib/components/desktop/DesktopIcon.svelte');

describe('desktop icon labels are readable', () => {
	it('wraps to two lines instead of truncating', () => {
		expect(ICON).toContain('line-clamp-2');
		// The label span must not fall back to a single truncated line.
		const label = ICON.slice(ICON.indexOf('<span class="line-clamp-2'));
		expect(label.slice(0, 200)).not.toContain('truncate');
	});

	it('exposes the full label as the title', () => {
		expect(ICON).toContain('title={item.label}');
	});

	it('still renders the label text itself (no aria-label duplication)', () => {
		const label = ICON.slice(ICON.indexOf('title={item.label}'));
		expect(label.slice(0, 80)).toContain('{item.label}');
		expect(ICON).not.toContain('aria-label={item.label}');
	});
});
