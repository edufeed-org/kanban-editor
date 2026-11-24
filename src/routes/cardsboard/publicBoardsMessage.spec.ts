import { describe, it, expect } from 'vitest';
import { emptyResultMessage, NO_RELAYS_MESSAGE } from './publicBoardsMessage';

describe('emptyResultMessage', () => {
	it('no relays configured -> connection hint', () => {
		expect(emptyResultMessage([], 0)).toBe(NO_RELAYS_MESSAGE);
	});
	it('relays configured but none connected -> connection hint', () => {
		expect(emptyResultMessage(['wss://a'], 0)).toBe(NO_RELAYS_MESSAGE);
	});
	it('connected but empty -> no boards', () => {
		expect(emptyResultMessage(['wss://a'], 1)).toBe('Keine Boards in den Relays gefunden');
	});
});
