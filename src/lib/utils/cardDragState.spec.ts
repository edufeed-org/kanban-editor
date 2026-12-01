import { describe, it, expect, vi } from 'vitest';
import { broadcastCardDragState } from './cardDragState';

describe('broadcastCardDragState', () => {
	it('dispatches kanbanCardDragState with detail', () => {
		const target = new EventTarget();
		vi.stubGlobal('window', target);
		const fn = vi.fn();
		window.addEventListener('kanbanCardDragState', fn);
		broadcastCardDragState(true, 'inbox');
		vi.unstubAllGlobals();
		expect((fn.mock.calls[0][0] as CustomEvent).detail).toEqual({ isActive: true, sourceColumnId: 'inbox' });
	});
});
