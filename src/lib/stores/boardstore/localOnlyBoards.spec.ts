import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { settingsStore } from '../settingsStore.svelte.js';
import { BoardStorage } from './storage.js';
import { BoardOperations } from './operations.js';
import { isLocalOnly, relaysFor, snapshotLocalOnlyBoards } from './localOnlyBoards.js';
import { publishBoard } from './nostr/publish.js';

const publishOrQueue = vi.fn();
vi.mock('$lib/stores/syncManager.svelte.js', () => ({ getSyncManager: () => ({ publishOrQueue }) }));

// BoardStorage.loadBoardIds() scans Object.keys(localStorage), so the keys must be enumerable
function enumerableStorage(): Storage {
	const t: Record<string, string> = {};
	const m: any = {
		getItem: (k: string) => (k in t ? t[k] : null),
		setItem: (k: string, v: string) => void (t[k] = String(v)),
		removeItem: (k: string) => void delete t[k]
	};
	return new Proxy(t, { get: (o, p: string) => (p in m ? m[p] : o[p]) }) as unknown as Storage;
}

const RELAYS = ['wss://relay.test'];
const board = (id: string, props: Partial<ConstructorParameters<typeof Board>[0]> = {}) =>
	new Board({ id, name: id, ...props });

describe('local-only boards (private relays removed)', () => {
	const saved = settingsStore.settings.relaysPublic;

	beforeEach(() => {
		const storage = enumerableStorage();
		vi.stubGlobal('window', { localStorage: storage });
		vi.stubGlobal('localStorage', storage);
		settingsStore.settings.relaysPublic = RELAYS;
		publishOrQueue.mockReset();
	});

	afterEach(() => {
		settingsStore.settings.relaysPublic = saved;
		vi.unstubAllGlobals();
	});

	it('lists only private boards that never reached a relay', () => {
		BoardStorage.saveBoard(board('board-never-sent'));
		BoardStorage.saveBoard(board('board-was-on-relay', { eventId: 'e1' }));
		BoardStorage.saveBoard(board('board-published', { publishState: 'published' }));

		snapshotLocalOnlyBoards();

		expect(isLocalOnly('board-never-sent')).toBe(true);
		expect(isLocalOnly('board-was-on-relay')).toBe(false);
		expect(isLocalOnly('board-published')).toBe(false);
		expect(relaysFor({ id: 'board-never-sent' })).toEqual([]);
		expect(relaysFor({ id: 'board-was-on-relay' })).toEqual(RELAYS);
	});

	it('runs once: boards created after the upgrade publish normally', () => {
		snapshotLocalOnlyBoards();
		BoardStorage.saveBoard(board('board-created-later'));
		snapshotLocalOnlyBoards();
		expect(relaysFor({ id: 'board-created-later' })).toEqual(RELAYS);
	});

	it('a local-only board publishes nowhere until its owner saves a status', async () => {
		const b = board('board-never-sent');
		BoardStorage.saveBoard(b);
		snapshotLocalOnlyBoards();

		await publishBoard(b);
		expect(publishOrQueue.mock.calls[0][4]).toEqual([]);

		BoardOperations.setBoardPublishState(b, 'private');
		await publishBoard(b);
		expect(publishOrQueue.mock.calls[1][4]).toEqual(RELAYS);
	});
});
