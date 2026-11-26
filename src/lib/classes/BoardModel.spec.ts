import { describe, it, expect } from 'vitest';
import { Board } from './BoardModel.js';

describe('Board.resolveColumn', () => {
  const b = new Board({ name: 'B', columns: [{ id: 'c-a', name: 'To Do' }, { id: 'c-b', name: 'In Progress' }] });
  const at = (columnName?: string, legacyColumnName?: string) => b.resolveColumn({ columnName, legacyColumnName }).id;
  it('exact name', () => expect(at('In Progress')).toBe('c-b'));
  it('case-insensitive', () => expect(at('in progress')).toBe('c-b'));
  it('legacy id', () => expect(at('c-b')).toBe('c-b'));
  it('legacy col_label when s misses', () => expect(at('gone-id', 'In Progress')).toBe('c-b'));
  it('unknown and undefined fall back to first', () => {
    expect(at('Nope', 'Nope')).toBe('c-a');
    expect(at(undefined)).toBe('c-a');
  });
  it("a miss keeps an existing card's column", () => {
    const k = new Board({ name: 'K', columns: [{ id: 'c-a', name: 'A' }, { id: 'c-b', name: 'B', cards: [{ id: 'k1', heading: 'K' }] }] });
    expect(k.resolveColumn({ id: 'k1', columnName: 'Unknown' }).id).toBe('c-b');
    expect(k.resolveColumn({ id: 'new', columnName: 'Unknown' }).id).toBe('c-a');
  });
  it('throws on a board without columns', () => {
    expect(() => new Board({ name: 'E', columns: [] }).resolveColumn({ columnName: 'x' })).toThrow();
  });
});

describe('Board.findColumnByStatus', () => {
  const b = new Board({ name: 'B', columns: [{ id: 'c-a', name: 'To Do' }, { id: 'c-b', name: 'In Progress' }] });
  it('matches by name, case-insensitive name and id', () => {
    expect(b.findColumnByStatus('In Progress')?.id).toBe('c-b');
    expect(b.findColumnByStatus('in progress')?.id).toBe('c-b');
    expect(b.findColumnByStatus('c-b')?.id).toBe('c-b');
  });
  it('is undefined for unknown and undefined', () => {
    expect(b.findColumnByStatus('Nope')).toBeUndefined();
    expect(b.findColumnByStatus(undefined)).toBeUndefined();
  });
});
