import { describe, it, expect } from 'vitest';
import { Board } from './BoardModel.js';

describe('Board.resolveColumn', () => {
  const b = new Board({ name: 'B', columns: [{ id: 'c-a', name: 'To Do' }, { id: 'c-b', name: 'In Progress' }] });
  it('exact name', () => expect(b.resolveColumn('In Progress').id).toBe('c-b'));
  it('case-insensitive', () => expect(b.resolveColumn('in progress').id).toBe('c-b'));
  it('legacy id', () => expect(b.resolveColumn('c-b').id).toBe('c-b'));
  it('unknown and undefined fall back to first', () => {
    expect(b.resolveColumn('Nope').id).toBe('c-a');
    expect(b.resolveColumn(undefined).id).toBe('c-a');
  });
  it('throws on a board without columns', () => {
    expect(() => new Board({ name: 'E', columns: [] }).resolveColumn('x')).toThrow();
  });
});
