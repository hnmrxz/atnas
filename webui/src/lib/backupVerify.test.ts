import { describe, expect, it } from 'vitest';
import {
	isFailureOutcome,
	isFullVerification,
	isSampledReport,
	isVerificationFailure,
	latestVerification,
	verificationBadge,
	verificationDetailRows,
	verificationFailureCount,
	verificationOutcomeLabelKey
} from './backupVerify';
import type {
	BackupVerification,
	BackupVerificationDetail,
	BackupVerificationRecord,
	VerificationState
} from './types';

const STATES: VerificationState[] = ['verified', 'sampled_verified', 'failed', 'unverifiable'];

function record(state: VerificationState, overrides: Partial<BackupVerificationRecord> = {}): BackupVerificationRecord {
	return {
		verified_at: '2026-12-10T04:00:00Z',
		state,
		sample: state === 'sampled_verified',
		snapshot_id: 'abcdef0123456789',
		files_in_snapshot: 10,
		files_sampled: state === 'verified' ? 10 : 4,
		files_compared: 10,
		files_matched: 10,
		files_mismatched: state === 'failed' ? 1 : 0,
		bytes_verified: 4096,
		summary: 'summary',
		...overrides
	};
}

function detail(
	outcome: BackupVerificationDetail['outcome'],
	path: string
): BackupVerificationDetail {
	return {
		path,
		outcome,
		expected_size: 10,
		restored_size: 10,
		note: 'note'
	};
}

function report(state: VerificationState, details: BackupVerificationDetail[] = []): BackupVerification {
	return {
		...record(state),
		defaulted_snapshot: true,
		stopped: state === 'sampled_verified' ? 'files' : '',
		bounds: { max_files: 32, max_bytes: 67108864, max_seconds: 120, max_file_bytes: 16777216, max_nodes: 30000 },
		files_restored: state === 'verified' ? 10 : 4,
		files_source_missing: 0,
		files_source_changed: 0,
		files_unmapped: 0,
		files_skipped_large: 0,
		files_unreadable: 0,
		bytes_restored: 4096,
		entries_enumerated: 40,
		enumeration_truncated: false,
		duration_ms: 1200,
		details
	};
}

describe('verification badges', () => {
	it('maps every verdict to a label and a badge variant', () => {
		for (const state of STATES) {
			const badge = verificationBadge(state);
			expect(badge, state).not.toBeNull();
			expect(badge!.labelKey, state).toMatch(/^backups\./);
			expect(badge!.state, state).toBe(state);
		}
	});

	it('has no badge before anything was verified', () => {
		expect(verificationBadge(null)).toBeNull();
		expect(verificationBadge(undefined)).toBeNull();
	});

	it('shows a failure as visually distinct from success and sampled success', () => {
		const verified = verificationBadge('verified')!;
		const sampled = verificationBadge('sampled_verified')!;
		const failed = verificationBadge('failed')!;

		// Not merely a different word: a different badge colour, extra emphasis,
		// and an explicit "must not read as good" flag.
		expect(failed.variant).toBe('destructive');
		expect(failed.variant).not.toBe(verified.variant);
		expect(failed.variant).not.toBe(sampled.variant);
		expect(failed.className.trim()).not.toBe('');
		expect(failed.loud).toBe(true);
		expect(verified.loud).toBe(false);
		expect(sampled.loud).toBe(false);
		expect(failed.labelKey).not.toBe(verified.labelKey);
		expect(failed.labelKey).not.toBe(sampled.labelKey);
	});

	it('keeps sampled-verified distinct from full verification', () => {
		const verified = verificationBadge('verified')!;
		const sampled = verificationBadge('sampled_verified')!;
		expect(sampled.labelKey).not.toBe(verified.labelKey);
		expect(sampled.variant).not.toBe(verified.variant);
		expect(isFullVerification(record('verified'))).toBe(true);
		expect(isFullVerification(record('sampled_verified'))).toBe(false);
	});

	it('only a failed verdict counts as a verification failure', () => {
		expect(isVerificationFailure('failed')).toBe(true);
		for (const state of STATES.filter((state) => state !== 'failed')) {
			expect(isVerificationFailure(state), state).toBe(false);
		}
		expect(isVerificationFailure(null)).toBe(false);
	});
});

describe('verification report helpers', () => {
	it('prefers the live report over the persisted record', () => {
		const live = report('failed');
		const stored = record('verified');
		expect(latestVerification(live, stored)).toBe(live);
		expect(latestVerification(null, stored)).toBe(stored);
		expect(latestVerification(undefined, null)).toBeNull();
	});

	it('puts mismatches and restore errors ahead of matched rows', () => {
		const rows = verificationDetailRows(
			report('failed', [
				detail('matched', 'a/matched.bin'),
				detail('unmapped', 'b/unmapped.bin'),
				detail('restore_error', 'c/unreadable.bin'),
				detail('mismatch', 'd/mismatch.bin'),
				detail('source_changed', 'e/changed.bin')
			])
		);
		expect(rows.map((row) => row.outcome)).toEqual([
			'mismatch',
			'restore_error',
			'matched',
			'source_changed',
			'unmapped'
		]);
	});

	it('has no rows without a report', () => {
		expect(verificationDetailRows(null)).toEqual([]);
	});

	it('counts mismatched and unreadable files as failures', () => {
		expect(verificationFailureCount(report('failed'))).toBe(1);
		expect(
			verificationFailureCount({ ...report('failed'), files_mismatched: 2, files_unreadable: 1 })
		).toBe(3);
		expect(verificationFailureCount(null)).toBe(0);
	});

	it('marks bound-limited reports as sampled', () => {
		expect(isSampledReport(report('sampled_verified'))).toBe(true);
		expect(isSampledReport(report('verified'))).toBe(false);
		expect(isSampledReport({ ...report('verified'), enumeration_truncated: true })).toBe(true);
		expect(isSampledReport(null)).toBe(false);
	});

	it('labels failure rows as failures and skipped comparisons as skipped', () => {
		expect(verificationOutcomeLabelKey('mismatch')).toBe('backups.verifyOutcomeMismatch');
		expect(verificationOutcomeLabelKey('restore_error')).toBe('backups.verifyOutcomeUnreadable');
		expect(verificationOutcomeLabelKey('matched')).toBe('backups.verifyOutcomeMatched');
		for (const skipped of ['source_changed', 'source_missing', 'unmapped'] as const) {
			expect(verificationOutcomeLabelKey(skipped)).toBe('backups.verifyOutcomeSkipped');
		}
		expect(isFailureOutcome('mismatch')).toBe(true);
		expect(isFailureOutcome('restore_error')).toBe(true);
		expect(isFailureOutcome('matched')).toBe(false);
		expect(isFailureOutcome('source_changed')).toBe(false);
	});
});
