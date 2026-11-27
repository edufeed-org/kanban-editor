// Live defect: every fresh login session turned the demo board into another "🏠 Mein erstes Board", because the
// "no boards yet" check ran on local state before the user's boards were loaded from the relay.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BoardStore } from './kanbanStore.svelte';
import { authStore } from './authStore.svelte.js';
import { Board } from '../classes/BoardModel.js';
import { BoardStorage } from './boardstore/storage.js';
import { settingsStore } from './settingsStore.svelte.js';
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

	// A relay mock for the current `store`
	const mockRelay = () => {
		const nostr = (store as any).nostrIntegration;
		nostr.ready = true;
		vi.spyOn(store, 'loadSharedBoardsAsync').mockResolvedValue();
		vi.spyOn(nostr, 'loadBoardsFromNostr').mockImplementation(async (_current: any, done: any) => {
			const found = relay(store);
			if (found) done(BoardStorage.loadBoardIds(), false);
			return found;
		});
	};

	beforeEach(() => {
		(globalThis as any).fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
		localStorage.clear();
		vi.spyOn(authStore, 'currentUser', 'get').mockReturnValue(null);
		vi.spyOn(authStore, 'getPubkey').mockReturnValue(null);
		store = new BoardStore(); // anonymous: demo board
		mockRelay();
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

		const editDemo = (fn: (card: any) => void) => {
			const card = demoCols()[0].cards[0];
			fn(card);
			BoardStorage.saveBoard((store as any).board);
		};

		it('an added image, a rewritten comment text and board tags each count as edited', async () => {
			for (const edit of [
				(c: any) => c.update({ image: 'https://example.com/i.png' }),
				(c: any) => { c.addComment('first', 'a'); },
				(c: any) => { (store as any).board.tags = ['mine']; }
			]) {
				localStorage.clear();
				store = new BoardStore();
				mockRelay();
				editDemo(edit);
				expect((store as any).isDemoBoardEdited(BoardStorage.loadBoard('demo-board'))).toBe(true);
			}
			// comment text rewritten, count unchanged
			const card = demoCols()[0].cards[0];
			card.addComment('one', 'a');
			BoardStorage.saveBoard((store as any).board);
			(store as any).recordDemoBaseline();
			card.comments[0].text = 'two';
			BoardStorage.saveBoard((store as any).board);
			expect((store as any).isDemoBoardEdited(BoardStorage.loadBoard('demo-board'))).toBe(true);
		});

		describe('demo board from a configured source', () => {
			const sourced = () => new Board({ id: 'demo-board', name: 'Quell-Demo', author: '0'.repeat(64), columns: [{ name: 'Quelle', cards: [{ heading: 'Aus Nostr' }] }] });
			const flush = () => new Promise((r) => setTimeout(r, 0));
			const loadSourced = async () => {
				settingsStore.settings.demoBoardSourceAddress = 'naddr1x';
				vi.spyOn(BoardStore.prototype as any, 'loadDemoBoardFromSourceAsync').mockImplementation(async () => sourced());
				localStorage.clear();
				store = new BoardStore();
				mockRelay();
				await flush();
			};
			afterEach(() => { settingsStore.settings.demoBoardSourceAddress = null; });

			it('untouched: no extra board; also while it is still the loading placeholder', async () => {
				await loadSourced();
				expect(BoardStorage.loadBoard('demo-board')?.name).toBe('Quell-Demo');
				withRelayBoard();
				await login();
				expect(store.getAllBoards().map((b: any) => b.id)).toEqual([RB]);
				const placeholder = new Board({ id: 'demo-board', name: '⏳ Demo-Board wird geladen...', columns: [] });
				expect((store as any).isDemoBoardEdited(placeholder)).toBe(false);
			});

			it('edited: kept as extra board, a name the visitor chose stays', async () => {
				await loadSourced();
				const b = (store as any).board;
				b.columns[0].cards[0].update({ heading: 'Meine Karte' });
				b.name = 'Mein Name';
				BoardStorage.saveBoard(b);
				withRelayBoard();
				await login();
				expect(extras().map((x: any) => x.name)).toEqual(['Mein Name']);
			});
		});

		describe('loading placeholder (source never loaded)', () => {
			const PH = '⏳ Demo-Board wird geladen...';
			it('default cards edited: kept as extra board', async () => {
				withRelayBoard();
				const cardId = store.createCard(demoCols()[0].id, 'Meine Demo-Arbeit', undefined, { publish: false });
				(store as any).board.name = PH;
				BoardStorage.saveBoard((store as any).board);
				await login();
				expect(extras()).toHaveLength(1);
				expect(BoardStorage.loadBoard(extras()[0].id)!.findCardAndColumn(cardId)).toBeTruthy();
			});
			it('untouched (default cards, or no columns): no extra board', async () => {
				(store as any).board.name = PH;
				expect((store as any).isDemoBoardEdited((store as any).board)).toBe(false);
				expect((store as any).isDemoBoardEdited(new Board({ id: 'demo-board', name: PH, columns: [] }))).toBe(false);
			});
		});

		it('a corrupt stored baseline falls back to the default instead of throwing', async () => {
			withRelayBoard();
			store.createCard(demoCols()[0].id, 'x', undefined, { publish: false });
			localStorage.setItem('kanban-demo-board-baseline', '{not json');
			await login();
			expect(extras()).toHaveLength(1);
		});

		it('a demo board that is still named like the baseline is renamed when kept', async () => {
			withRelayBoard();
			store.createCard(demoCols()[0].id, 'x', undefined, { publish: false });
			await login();
			expect(extras().map((x: any) => x.name)).toEqual(['📝 Meine Demo-Arbeit']);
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
