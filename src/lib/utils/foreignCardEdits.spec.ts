import { describe, it, expect } from 'vitest';
import { foldCardEvents, nostrEventToCard } from './nostrEvents.js';
import type { NostrEvent } from 'nostr-tools';

const own = (id: string, ts: number, extra: string[][] = []): NostrEvent => ({
  id, pubkey: 'owner', kind: 30302, created_at: Math.floor(ts / 1000), content: '', sig: '',
  tags: [['d', 'c1'], ['title', 'T'], ['ts', String(ts)], ...extra],
});
const foreign = (id: string, ts: number, extra: string[][] = []): NostrEvent => ({
  id, pubkey: 'maint', kind: 30302, created_at: Math.floor(ts / 1000), content: '', sig: '',
  tags: [['d', 'c1'], ['title', 'T2'], ...extra],
});
const fullOwn = () => own('a', 1_000_000, [['color', 'red'], ['image', 'http://i'], ['author', 'orig'], ['state', 'published']]);
const parse = (evs: NostrEvent[]) => nostrEventToCard(foldCardEvents(evs)[0]);

describe('foreign client edits keep our extra tags', () => {
  it('keeps colour, image, author, state from the newest earlier own version', () => {
    const c = parse([fullOwn(), foreign('b', 2_000_000)]);
    expect(c).toMatchObject({ heading: 'T2', color: 'red', image: 'http://i', author: 'orig', publishState: 'published' });
  });
  it('uses the foreign version\'s own colour when it carries one', () => {
    expect(parse([fullOwn(), foreign('b', 2_000_000, [['color', 'blue']])]).color).toBe('blue');
  });
  it('own newer version with cleared colour stays cleared', () => {
    const c = parse([fullOwn(), own('b', 2_000_000, [['author', 'orig']])]);
    expect(c.color).toBeUndefined();
    expect(c.image).toBeUndefined();
  });
  it('no earlier own version: today\'s defaults', () => {
    const c = parse([foreign('b', 2_000_000)]);
    expect(c).toMatchObject({ color: undefined, image: undefined, author: 'maint', publishState: 'private' });
  });
  it('tombstone stays a tombstone and gets nothing', () => {
    const [w] = foldCardEvents([fullOwn(), foreign('b', 2_000_000, [['archived', '1']])]);
    expect(w.tags.some(t => t[0] === 'color')).toBe(false);
    expect(nostrEventToCard(w).archived).toBe(true);
  });
});
