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
	vms: 'text-[var(--tone-indigo-ink)]'
};

/** Ink class for one app glyph; unknown ids fall back to the brand patina. */
export function pageGlyphTone(pageId: string | null | undefined): string {
	if (pageId && pageId in GLYPH_TONE) return GLYPH_TONE[pageId as DesktopPageId];
	return 'text-[var(--tone-patina-ink)]';
}
