/**
 * v2.1 category tones for the desktop's app glyphs (goal: 丰富色彩).
 *
 * One muted archive hue per system app, drawn from the `--tone-*-ink` tokens
 * in app.css: patina, ochre, clay, sage, indigo, plum. The tone is applied to
 * the GLYPH only — labels and hit areas stay ink/muted — so the dock and the
 * icon column gain colour without turning into a sticker sheet.
 *
 * Not for state: success/warning/destructive keep their own tokens.
 */
import type { DesktopPageId } from './appRegistry';

const GLYPH_TONE: Record<DesktopPageId, string> = {
	dashboard: 'text-[var(--tone-patina-ink)]',
	filesystems: 'text-[var(--tone-ochre-ink)]',
	files: 'text-[var(--tone-clay-ink)]',
	alerts: 'text-[var(--tone-plum-ink)]',
	apps: 'text-[var(--tone-indigo-ink)]',
	photos: 'text-[var(--tone-sage-ink)]',
	backups: 'text-[var(--tone-sage-ink)]',
	downloads: 'text-[var(--tone-ochre-ink)]',
	logs: 'text-[var(--tone-plum-ink)]',
	vms: 'text-[var(--tone-indigo-ink)]',
	settings: 'text-[var(--tone-indigo-ink)]',
	users: 'text-[var(--tone-clay-ink)]',
	sharing: 'text-[var(--tone-ochre-ink)]',
	disks: 'text-[var(--tone-ochre-ink)]',
	terminal: 'text-[var(--tone-plum-ink)]'
};

/** Ink class for one app glyph; unknown ids fall back to the brand patina. */
export function pageGlyphTone(pageId: string | null | undefined): string {
	if (pageId && pageId in GLYPH_TONE) return GLYPH_TONE[pageId as DesktopPageId];
	return 'text-[var(--tone-patina-ink)]';
}

/**
 * v3: a coloured "app tile" (macOS-like rounded icon) for the dock.
 * Returns an inline background-image (135° gradient); the glyph on top is white.
 * Unknown ids fall back to the ATNAS brand blue.
 */
const TILE: Record<string, [string, string]> = {
	dashboard: ['#64D2FF', '#0A84FF'],
	filesystems: ['#30D158', '#0A8F5A'],
	files: ['#FFD60A', '#FF9F0A'],
	alerts: ['#FF6961', '#FF3B30'],
	apps: ['#BF5AF2', '#7B3FE4'],
	photos: ['#FF375F', '#AF52DE'],
	backups: ['#5AC8FA', '#32ADE6'],
	downloads: ['#64D2FF', '#0A84FF'],
	logs: ['#8E8E93', '#48484A'],
	vms: ['#5E5CE6', '#3634D8']
};

export function appTileStyle(pageId: string | null | undefined): string {
	const pair = (pageId && TILE[pageId]) || ['#64D2FF', '#0A84FF'];
	return `background-image: linear-gradient(135deg, ${pair[0]}, ${pair[1]})`;
}
