/**
 * Pure mapping for backup-verification verdicts.
 *
 * The Backups page needs one rule set for "what does this verdict look like and
 * what does it claim", so a `failed` verdict can never be dressed up as success
 * and a `sampled_verified` verdict can never look like full coverage. Nothing
 * here touches Svelte, the client or the DOM, which is what makes it testable.
 */

import type { BadgeVariant } from '$lib/components/ui/badge';
import type {
	BackupVerification,
	BackupVerificationDetail,
	BackupVerificationRecord,
	VerificationState
} from './types';

/** Everything the row and the dialog need to render one verdict. */
export interface VerificationBadge {
	state: VerificationState;
	/** i18n key for the short label. */
	labelKey: string;
	variant: BadgeVariant;
	/** Extra classes on the badge; the failure badge is deliberately loud. */
	className: string;
	/** True for verdicts that must not read as "all good". */
	loud: boolean;
}

const BADGES: Record<VerificationState, VerificationBadge> = {
	verified: {
		state: 'verified',
		labelKey: 'backups.verifyVerified',
		variant: 'default',
		className: '',
		loud: false
	},
	sampled_verified: {
		state: 'sampled_verified',
		labelKey: 'backups.verifySampled',
		variant: 'secondary',
		className: '',
		loud: false
	},
	// A destructive badge, bold and upper-case: the one thing on this page that
	// must be impossible to skim past.
	failed: {
		state: 'failed',
		labelKey: 'backups.verifyFailedBadge',
		variant: 'destructive',
		className: 'font-bold uppercase tracking-wide',
		loud: true
	},
	unverifiable: {
		state: 'unverifiable',
		labelKey: 'backups.verifyUnverifiable',
		variant: 'outline',
		className: 'text-muted-foreground',
		loud: false
	}
};

/** Badge for a verdict; `null` when there is nothing recorded yet. */
export function verificationBadge(
	state: VerificationState | null | undefined
): VerificationBadge | null {
	if (!state) return null;
	return BADGES[state] ?? null;
}

/** True only for a data-integrity failure. */
export function isVerificationFailure(state: VerificationState | null | undefined): boolean {
	return state === 'failed';
}

/** True only when the verdict claims the whole snapshot was covered. */
export function isFullVerification(
	verification: Pick<BackupVerificationRecord, 'state'> | null | undefined
): boolean {
	return verification?.state === 'verified';
}

/**
 * Pick the verdict to show for a profile. The in-session report wins because it
 * is fresher than the persisted record; the persisted record is what survives a
 * reload.
 */
export function latestVerification(
	live: BackupVerification | BackupVerificationRecord | null | undefined,
	stored: BackupVerificationRecord | null | undefined
): BackupVerificationRecord | null {
	return live ?? stored ?? null;
}

const OUTCOME_ORDER: Record<BackupVerificationDetail['outcome'], number> = {
	// The rows a human must see first.
	mismatch: 0,
	restore_error: 1,
	matched: 2,
	source_changed: 3,
	source_missing: 4,
	unmapped: 5
};

/**
 * Details for the report dialog, worst first so a mismatch is never buried
 * under dozens of matched rows. Stable within an outcome by path.
 */
export function verificationDetailRows(
	report: BackupVerification | null | undefined
): BackupVerificationDetail[] {
	if (!report) return [];
	return [...report.details].sort((left, right) => {
		const byOutcome = (OUTCOME_ORDER[left.outcome] ?? 99) - (OUTCOME_ORDER[right.outcome] ?? 99);
		return byOutcome !== 0 ? byOutcome : left.path.localeCompare(right.path);
	});
}

/** How many files a report could not prove (mismatched or unreadable). */
export function verificationFailureCount(
	report: BackupVerification | null | undefined
): number {
	if (!report) return 0;
	return report.files_mismatched + report.files_unreadable;
}

const OUTCOME_LABEL_KEYS: Record<BackupVerificationDetail['outcome'], string> = {
	matched: 'backups.verifyOutcomeMatched',
	mismatch: 'backups.verifyOutcomeMismatch',
	// A source that changed or disappeared is not a backup failure; it simply
	// could not be used as the reference. All three share one honest label.
	source_changed: 'backups.verifyOutcomeSkipped',
	source_missing: 'backups.verifyOutcomeSkipped',
	unmapped: 'backups.verifyOutcomeSkipped',
	restore_error: 'backups.verifyOutcomeUnreadable'
};

/** i18n key for one detail row's verdict label. */
export function verificationOutcomeLabelKey(
	outcome: BackupVerificationDetail['outcome']
): string {
	return OUTCOME_LABEL_KEYS[outcome] ?? 'backups.verifyOutcomeSkipped';
}

/** True for rows that represent a real failure (red, not muted). */
export function isFailureOutcome(outcome: BackupVerificationDetail['outcome']): boolean {
	return outcome === 'mismatch' || outcome === 'restore_error';
}

/** Whether a report was limited by a bound rather than the snapshot's size. */
export function isSampledReport(report: BackupVerification | null | undefined): boolean {
	return Boolean(
		report && (report.sample || report.enumeration_truncated || report.stopped !== '')
	);
}
