import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { query } from '$lib/nostr/pool';
import { BoardSharingOperations } from './sharing';

vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(async () => []) }));

describe('BoardSharingOperations.loadLeaveRequestsForBoard', () => {
	beforeEach(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('liefert Map requesterPubkey -> eventInfo', async () => {
		const boardRef = '30301:owner-hex:board-123';
		const dTag = `kanban-leave-request:${boardRef}`;

		vi.mocked(query).mockResolvedValueOnce([
			{ id: 'e1', pubkey: 'user-a', created_at: 123, tags: [['d', dTag]] },
			{ id: 'e2', pubkey: 'user-b', created_at: 456, tags: [['d', dTag], ['p', 'owner-hex']] },
			// wrong d-tag -> ignored
			{ id: 'e3', pubkey: 'user-c', created_at: 789, tags: [['d', 'kanban-leave-request:other']] },
			// missing pubkey/id -> ignored
			{ id: '', pubkey: 'user-d', created_at: 999, tags: [['d', dTag]] },
		] as any);

		const result = await BoardSharingOperations.loadLeaveRequestsForBoard(boardRef);
		expect(vi.mocked(query)).toHaveBeenCalledWith({ kinds: [30000], '#d': [dTag] });
		expect(Object.keys(result).sort()).toEqual(['user-a', 'user-b']);
		expect(result['user-a']).toEqual({ eventId: 'e1', createdAt: 123 });
		expect(result['user-b']).toEqual({ eventId: 'e2', createdAt: 456 });
	});

	it('liefert leere Map, wenn keine Events gefunden werden', async () => {
		const result = await BoardSharingOperations.loadLeaveRequestsForBoard('30301:owner-hex:board-456');
		expect(result).toEqual({});
	});
});
