// Live defect: every fresh login session turned the demo board into another "🏠 Mein erstes Board", because the
// "no boards yet" check ran on local state before the user's boards were loaded from the relay.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { authStore } from './authStore.svelte.js';
import { Board } from '../classes/BoardModel.js';
import { BoardStorage } from './boardstore/storage.js';
import { generateDTag } from '../utils/idGenerator.js';

vi.mock('./syncManager.svelte', async (orig) => ({
	...(await orig<any>()),
	getSyncManager: () => ({ publishOrQueue: async (e: any) => ({ ...e, id: 'ev' }) })
}));

const HEX = 'c'.repeat(64);
const FIRST = '🏠 Mein erstes Board';
const RB = generateDTag();

describe('BoardStore: default first board after login', () => {
	let store: BoardStore;
	let relay: (store: BoardStore) => number | null;

	const firstBoards = () => store.getAllBoards().filter((b: any) => b.name === FIRST);

	async function login() {
		vi.spyOn(authStore, 'currentUser', 'get').mockReturnValue({ pubkey: HEX, npub: 'npub-test' });
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(HEX);
		await store.onAuthChanged();
		await store.loadBoardsFromNostr();
	}

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		vi.spyOn(authStore, 'currentUser', 'get').mockReturnValue(null);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(null);
		store = new BoardStore(); // anonymous: demo board
		const nostr = (store as any).nostrIntegration;
		nostr.ready = true;
		vi.spyOn(store, 'loadSharedBoardsAsync').mockResolvedValue();
		vi.spyOn(nostr, 'loadBoardsFromNostr').mockImplementation(async (_current: any, done: any) => {
			const found = relay(store);
			if (found) done(BoardStorage.loadBoardIds(), false);
			return found;
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it('the relay has boards of the user: no first board is created, the demo board is gone', async () => {
		relay = () => {
			BoardStorage.saveBoard(new Board({ name: 'Vom Relay', author: HEX }));
			return 1;
		};
		await login();
		expect(firstBoards()).toHaveLength(0);
		expect(store.getAllBoards().map((b: any) => b.name)).toEqual(['Vom Relay']);
		expect(BoardStorage.loadBoard('demo-board')).toBeNull();
	});

	it('the relay has none: exactly one first board', async () => {
		relay = () => 0;
		await login();
		expect(firstBoards()).toHaveLength(1);
		await store.loadBoardsFromNostr(); // a second load in the same session adds nothing
		expect(firstBoards()).toHaveLength(1);
	});

	it('the relay could not be reached: nothing is created, the normal empty state shows, the demo board is kept', async () => {
		relay = () => null;
		const cardId = store.createCard((store as any).board.columns[0].id, 'Meine Demo-Arbeit', undefined, { publish: false }); // anonymous demo work
		await login();
		expect(store.getAllBoards()).toHaveLength(0);
		expect(store.data.id).toBe('placeholder-board');
		// kept: a later successful load decides
		expect(BoardStorage.loadBoard('demo-board')?.findCardAndColumn(cardId)?.card.heading).toBe('Meine Demo-Arbeit');
	});

	it('relay not reached, then a successful empty load: the demo work becomes the first board exactly once', async () => {
		relay = () => null;
		const cardId = store.createCard((store as any).board.columns[0].id, 'Meine Demo-Arbeit', undefined, { publish: false });
		await login();
		relay = () => 0;
		await store.loadBoardsFromNostr();
		expect(firstBoards()).toHaveLength(1);
		expect(BoardStorage.loadBoard(firstBoards()[0].id)?.findCardAndColumn(cardId)).toBeTruthy();
		expect(BoardStorage.loadBoard('demo-board')).toBeNull();
		await store.loadBoardsFromNostr();
		expect(firstBoards()).toHaveLength(1);
	});

	describe('demo work of a user who already has boards', () => {
		const demoCols = () => (store as any).board.columns;
		const withRelayBoard = () => {
			relay = () => {
				BoardStorage.saveBoard(new Board({ id: RB, name: 'Vom Relay', author: HEX }));
				return 1;
			};
		};
		const extras = () => store.getAllBoards().filter((b: any) => b.id !== RB);

		it('edited demo board: kept as one additional unpublished board, existing board untouched', async () => {
			withRelayBoard();
			const cardId = store.createCard(demoCols()[0].id, 'Meine Demo-Arbeit', undefined, { publish: false });
			await login();
			expect(extras()).toHaveLength(1);
			const extra = BoardStorage.loadBoard(extras()[0].id)!;
			expect(extra.findCardAndColumn(cardId)?.card.heading).toBe('Meine Demo-Arbeit');
			expect(extra.author).toBe(HEX);
			expect(extra.name).not.toBe(FIRST);
			expect(BoardStorage.loadBoard('demo-board')).toBeNull();
			expect(BoardStorage.loadBoard(RB)?.name).toBe('Vom Relay');
			await store.loadBoardsFromNostr(); // repeat login: no second copy
			expect(extras()).toHaveLength(1);
		});

		it('untouched demo board: dropped, no extra board', async () => {
			withRelayBoard();
			await login();
			expect(store.getAllBoards().map((b: any) => b.id)).toEqual([RB]);
			expect(BoardStorage.loadBoard('demo-board')).toBeNull();
		});

		it('relay not reached, a real local board exists: the demo work is not lost', async () => {
			relay = () => null;
			const cardId = store.createCard(demoCols()[0].id, 'Meine Demo-Arbeit', undefined, { publish: false });
			BoardStorage.saveBoard(new Board({ id: RB, name: 'Lokal', author: HEX }));
			(store as any).refreshBoardIds();
			await login();
			expect(extras()).toHaveLength(1);
			expect(BoardStorage.loadBoard(extras()[0].id)?.findCardAndColumn(cardId)).toBeTruthy();
			expect(firstBoards()).toHaveLength(0);
		});
	});
});
