import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isCardTombstoned, tombstoneCard, clearCardTombstone } from './deletedCards';

describe('isCardTombstoned()', () => {
	beforeEach(() => {
		const store = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => store.set(k, v),
			removeItem: (k: string) => store.delete(k)
		});
	});

	it('parses once and follows every write', () => {
		const parse = vi.spyOn(JSON, 'parse');
		tombstoneCard('board-1', 'card-1');
		parse.mockClear();

		expect(isCardTombstoned('board-1', 'card-1')).toBe(true);
		expect(isCardTombstoned('board-1', 'card-2')).toBe(false);
		expect(parse).toHaveBeenCalledTimes(1);

		clearCardTombstone('board-1', 'card-1');
		expect(isCardTombstoned('board-1', 'card-1')).toBe(false);
		parse.mockRestore();
	});
});
