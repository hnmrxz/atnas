/**
 * The unsaved-changes guard: one state machine for "closing asks first".
 *
 * Everything asserted here is pure state, which is why it can be tested in the
 * Node environment: which decision a close request produces, what the prompt
 * resolves to, and — the leak that matters — what is left on the dismiss stack
 * when the surface unmounts in the middle of the question.
 *
 * NOT asserted here, because vitest has no DOM: that Escape actually reaches the
 * surface, that the prompt is announced, that focus lands on "Keep editing".
 * Those are the browser gate's.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { confirmRespond, confirmState } from './confirm.svelte';
import { depth, ownerOf, resetDismissStack, surfaceStack } from './dismiss-stack';
import { i18n } from './i18n/i18n.svelte';
import {
	createUnsavedGuard,
	type UnsavedGuardOptions,
	type UnsavedPrompt
} from './unsaved-guard.svelte';

afterEach(() => {
	resetDismissStack();
	confirmState.open = false;
	confirmState.resolve = null;
	i18n.set('en');
});

/** A guard whose prompt the test resolves by hand. */
function deferredGuard(
	overrides: Partial<UnsavedGuardOptions> & { dirty?: () => boolean } = {}
) {
	const close = vi.fn();
	let resolve: ((discard: boolean) => void) | null = null;
	const prompts: UnsavedPrompt[] = [];
	const guard = createUnsavedGuard({
		id: 'editor',
		dirty: () => true,
		close,
		ask: (prompt) => {
			prompts.push(prompt);
			return new Promise<boolean>((settle) => {
				resolve = settle;
			});
		},
		...overrides
	});
	return {
		guard,
		close,
		prompts,
		discard: () => resolve?.(true),
		keep: () => resolve?.(false)
	};
}

describe('unsaved guard: closing with nothing pending', () => {
	it('answers "yes" immediately, never asks, and leaves the close to the caller', () => {
		const close = vi.fn();
		let asked = 0;
		const guard = createUnsavedGuard({
			id: 'editor',
			dirty: () => false,
			close,
			ask: () => {
				asked += 1;
				return Promise.resolve(false);
			}
		});

		expect(guard.confirmClose()).toBe(true);
		// Purity is the point: the primitive performing the close is the only thing
		// that closes a clean surface, so asking twice in one gesture is harmless.
		expect(close).not.toHaveBeenCalled();
		expect(guard.confirmClose()).toBe(true);
		expect(close).not.toHaveBeenCalled();
		expect(asked).toBe(0);
		expect(guard.asking).toBe(false);
		// Nothing registered: a surface with no work pending must not sit on the
		// dismiss stack.
		expect(depth()).toBe(0);
	});
});

describe('unsaved guard: closing with pending changes asks first', () => {
	it('returns false, shows the question and registers the prompt on the stack', () => {
		const { guard, close, prompts } = deferredGuard();
		expect(guard.dirty).toBe(true);

		expect(guard.confirmClose(), 'the surface must stay open').toBe(false);
		expect(close).not.toHaveBeenCalled();
		expect(guard.asking).toBe(true);
		// The prompt is a surface of its own: while it is up, the drawer underneath
		// is NOT the Escape owner (this is what makes Escape cancel instead of
		// discarding).
		expect(ownerOf()).toBe('editor:confirm');
		expect(ownerOf('confirm')).toBe('editor:confirm');
		expect(prompts).toHaveLength(1);
		expect(prompts[0].title).toBe('Unsaved changes');
	});

	it('discarding closes the surface and unregisters the prompt', async () => {
		const { guard, close, discard } = deferredGuard();
		guard.confirmClose();
		discard();
		await Promise.resolve();

		expect(close).toHaveBeenCalledTimes(1);
		expect(guard.asking).toBe(false);
		expect(depth(), 'the prompt must not stay registered').toBe(0);
	});

	it('keeping the changes leaves the surface open and unregisters the prompt', async () => {
		const { guard, close, keep } = deferredGuard();
		guard.confirmClose();
		keep();
		await Promise.resolve();

		expect(close).not.toHaveBeenCalled();
		expect(guard.asking).toBe(false);
		expect(depth()).toBe(0);
	});

	it('a second request while the question is up does not stack a second prompt', () => {
		// The shell's confirm dialog is a singleton: opening it again would resolve
		// the first promise as "cancel", which reads to the operator as a stuck
		// surface.
		const { guard, prompts } = deferredGuard();
		expect(guard.confirmClose()).toBe(false);
		expect(guard.confirmClose()).toBe(false);
		expect(prompts).toHaveLength(1);
		expect(surfaceStack().filter((surface) => surface.kind === 'confirm')).toHaveLength(1);
	});

	it('asks on every close gesture: the guard has no "Escape path" of its own', () => {
		// `onBeforeClose` is the ONE hook the primitives call from Escape, an outside
		// press and the X button alike, so one request is enough to prove all three
		// reach this function.
		const { guard } = deferredGuard();
		expect(guard.confirmClose()).toBe(false);
		expect(guard.asking).toBe(true);
	});
});

describe('unsaved guard: Escape while the question is up means "keep editing"', () => {
	it('the prompt closes and the surface absorbs the key, rather than discarding', async () => {
		// The design-system ConfirmDialog is a modal that closes on Escape with
		// `onOpenChange(false)` → `confirmRespond(false)`. That is exactly "keep
		// editing", which is what was asked for: Escape triggers the same question,
		// and Escape on the question is a cancel. This test uses the REAL default
		// prompt (no injected `ask`), so it exercises that path.
		const close = vi.fn();
		const guard = createUnsavedGuard({ id: 'editor', dirty: () => true, close });
		expect(guard.confirmClose()).toBe(false);
		expect(confirmState.open).toBe(true);
		expect(ownerOf()).toBe('editor:confirm');

		confirmRespond(false);
		await Promise.resolve();
		await Promise.resolve();

		expect(close).not.toHaveBeenCalled();
		expect(guard.asking).toBe(false);
		expect(ownerOf(), 'the surface is the Escape owner again').toBeNull();
	});

	it('the same path with "discard" closes the surface', async () => {
		const close = vi.fn();
		const guard = createUnsavedGuard({ id: 'editor', dirty: () => true, close });
		guard.confirmClose();
		confirmRespond(true);
		await Promise.resolve();
		await Promise.resolve();
		expect(close).toHaveBeenCalledTimes(1);
		expect(depth()).toBe(0);
	});
});

describe('unsaved guard: the default prompt is the design-system dialog, translated', () => {
	it('uses the shared copy and reports both labels', () => {
		const guard = createUnsavedGuard({
			id: 'editor',
			dirty: () => true,
			close: () => {}
		});
		guard.confirmClose();
		expect(confirmState.open).toBe(true);
		expect(confirmState.title).toBe('Unsaved changes');
		expect(confirmState.message).toBe('Closing now discards the changes you have not saved.');
		expect(confirmState.confirmLabel).toBe('Discard changes');
		expect(confirmState.cancelLabel).toBe('Keep editing');
	});

	it('follows the locale when the prompt opens', () => {
		i18n.set('zh-CN');
		const guard = createUnsavedGuard({ id: 'editor', dirty: () => true, close: () => {} });
		guard.confirmClose();
		expect(confirmState.title).toBe('未保存的更改');
		expect(confirmState.confirmLabel).toBe('放弃更改');
		expect(confirmState.cancelLabel).toBe('继续编辑');
		guard.cancel();
	});

	it('a surface can override every string it shows', () => {
		let asked: UnsavedPrompt | null = null;
		const guard = createUnsavedGuard({
			id: 'picker',
			dirty: () => true,
			close: () => {},
			title: () => 'Discard the typed name?',
			message: () => 'The name is not created yet.',
			ask: (prompt) => {
				asked = prompt;
				return Promise.resolve(false);
			}
		});
		guard.confirmClose();
		expect(asked).toEqual({
			title: 'Discard the typed name?',
			message: 'The name is not created yet.',
			discardLabel: 'Discard changes',
			keepLabel: 'Keep editing'
		});
	});
});

describe('unsaved guard: unmount must not leave a registration behind', () => {
	it('dispose drops the prompt registration even mid-question', () => {
		const { guard } = deferredGuard();
		guard.confirmClose();
		expect(depth()).toBe(1);

		guard.dispose();
		expect(depth(), 'a leaked registration would swallow Escape forever').toBe(0);
		expect(guard.asking).toBe(false);
	});

	it('dispose is idempotent and safe when nothing was asked', () => {
		const { guard } = deferredGuard({ dirty: () => false });
		guard.dispose();
		guard.dispose();
		expect(depth()).toBe(0);
	});

	it('a prompt that resolves after unmount cannot close a surface that is gone', async () => {
		const { guard, close, discard } = deferredGuard();
		guard.confirmClose();
		guard.dispose();
		discard();
		await Promise.resolve();
		expect(close).not.toHaveBeenCalled();
		expect(depth()).toBe(0);
	});
});

describe('unsaved guard: programmatic paths', () => {
	it('discard() closes without asking, and pops a question that was already up', () => {
		const { guard, close } = deferredGuard();
		guard.confirmClose();
		expect(guard.asking).toBe(true);
		guard.discard();
		expect(close).toHaveBeenCalledTimes(1);
		expect(guard.asking).toBe(false);
		expect(depth()).toBe(0);
	});

	it('cancel() is a no-op when nothing is being asked', () => {
		const { guard, close } = deferredGuard({ dirty: () => false });
		guard.cancel();
		expect(close).not.toHaveBeenCalled();
		expect(guard.asking).toBe(false);
		expect(depth()).toBe(0);
	});

	it('reads `dirty` on every request, so a save clears the question', () => {
		let dirty = true;
		const guard = createUnsavedGuard({
			id: 'editor',
			dirty: () => dirty,
			close: () => {},
			ask: () => new Promise<boolean>(() => {})
		});
		expect(guard.confirmClose()).toBe(false);
		guard.cancel();
		dirty = false;
		expect(guard.confirmClose(), 'nothing pending any more').toBe(true);
	});
});
