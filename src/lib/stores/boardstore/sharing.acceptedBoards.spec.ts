import { describe, it, expect, beforeEach, vi } from 'vitest';
import { publish, query } from '$lib/nostr/pool';
import { BoardSharingOperations } from './sharing';

const ME = 'a'.repeat(64);
const OWNER_1 = 'b'.repeat(64);
const OWNER_2 = 'c'.repeat(64);

vi.mock('$lib/nostr/pool', async (orig) => ({ ...(await orig<any>()), query: vi.fn(), publish: vi.fn() }));
vi.mock('$lib/nostr/signer.svelte', () => ({ currentSigner: () => ({}) }));
vi.mock('../authStore.svelte.js', () => ({ authStore: { getPubkey: () => ME } }));

// A one-list relay: publish replaces the stored list, query returns it after a tick (like a real round trip)
let relayList: any = null;

function memoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
        removeItem: (k: string) => void data.delete(k),
        clear: () => data.clear(),
        key: (i: number) => [...data.keys()][i] ?? null,
        get length() { return data.size; },
    } as Storage;
}

const flush = () => new Promise((r) => setTimeout(r, 100));
const listRefs = () => (relayList?.tags ?? []).filter((t: string[]) => t[0] === 'a').map((t: string[]) => t[1]);

describe('accepted boards list (NIP-51, d=kanban-accepted-boards)', () => {
    beforeEach(() => {
        globalThis.localStorage = memoryStorage();
        (globalThis as any).window = {};
        localStorage.setItem('kanban-accepted-boards-v1', '[]');
        relayList = null;
        vi.clearAllMocks();
        vi.mocked(query).mockImplementation(async () => {
            await new Promise((r) => setTimeout(r, 5));
            return relayList ? [relayList] : [];
        });
        vi.mocked(publish).mockImplementation(async (t: any) => {
            await new Promise((r) => setTimeout(r, 5));
            relayList = { ...t, pubkey: ME, id: String(Math.random()) };
            return { event: relayList, acceptedBy: ['ws://test'] } as any;
        });
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    it('two quick accepts both land in the published list', async () => {
        BoardSharingOperations.acceptBoard('b1', OWNER_1);
        BoardSharingOperations.acceptBoard('b2', OWNER_2);
        await flush();

        expect(relayList.tags).toContainEqual(['d', 'kanban-accepted-boards']);
        expect(listRefs()).toEqual([`30301:${OWNER_1}:b1`, `30301:${OWNER_2}:b2`]);
    });

    it('a followed board is accepted locally without publishing', async () => {
        BoardSharingOperations.acceptBoard('b1', OWNER_1, false);
        await flush();

        expect(publish).not.toHaveBeenCalled();
        expect(BoardSharingOperations.isBoardAccepted('other', OWNER_1)).toBe(true);
    });

    it('another device reads the list: the owner no longer needs an invitation step', async () => {
        relayList = { kind: 30000, pubkey: ME, tags: [['d', 'kanban-accepted-boards'], ['a', `30301:${OWNER_1}:b1`], ['a', 'junk']] };
        expect(BoardSharingOperations.isBoardAccepted('b1', OWNER_1)).toBe(false);

        await BoardSharingOperations.syncAcceptedBoardsFromNostr(ME);

        expect(BoardSharingOperations.isBoardAccepted('b1', OWNER_1)).toBe(true);
        expect(BoardSharingOperations.isBoardAccepted('x', OWNER_2)).toBe(false);
        expect(JSON.parse(localStorage.getItem('kanban-accepted-boards-v1')!)).toEqual([`30301:${OWNER_1}:b1`]);
    });
});
