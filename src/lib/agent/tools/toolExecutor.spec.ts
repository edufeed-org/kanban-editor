import { describe, it, expect, vi } from 'vitest';
import { Board } from '$lib/classes/BoardModel';
import { executeToolCall, type ExecutionContext } from './toolExecutor';
import { buildToolSystemPrompt } from './toolSystemPrompt';

function makeCtx(confirm?: ExecutionContext['confirm']): ExecutionContext {
	const board = new Board({ name: 'Test', columns: [{ name: 'To Do', cards: [{ heading: 'Alt' }] }] });
	return { board, currentUserPubkey: null, currentUserName: null, triggerUpdate: () => {}, confirm };
}

const call = (name: string, args: object) => ({
	id: 'c1',
	type: 'function' as const,
	function: { name, arguments: JSON.stringify(args) }
});

describe('toolExecutor destructive safeguards', () => {
	it('populate_board keeps existing columns by default', async () => {
		const ctx = makeCtx();
		const res = await executeToolCall(call('populate_board', { title: 'Neu', columns: [{ name: 'Ideen' }] }), ctx);
		expect(res.success).toBe(true);
		expect(ctx.board.columns.map((c) => c.name)).toEqual(['To Do', 'Ideen']);
	});

	it('populate_board with removeUnusedColumns asks and aborts on decline', async () => {
		const confirm = vi.fn(() => false);
		const ctx = makeCtx(confirm);
		const res = await executeToolCall(
			call('populate_board', { title: 'Neu', columns: [{ name: 'Ideen' }], removeUnusedColumns: true }),
			ctx
		);
		expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"To Do"'));
		expect(res.success).toBe(false);
		expect(ctx.board.columns.map((c) => c.name)).toEqual(['To Do']);
	});

	it('delete_card asks and runs on accept', async () => {
		const confirm = vi.fn(() => true);
		const ctx = makeCtx(confirm);
		const res = await executeToolCall(call('delete_card', { card: 'Alt' }), ctx);
		expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"Alt"'));
		expect(res.success).toBe(true);
		expect(ctx.board.columns[0].cards).toHaveLength(0);
	});

	it('delete_column aborts on decline', async () => {
		const ctx = makeCtx(() => false);
		const res = await executeToolCall(call('delete_column', { column: 'To Do' }), ctx);
		expect(res.success).toBe(false);
		expect(ctx.board.columns).toHaveLength(1);
	});
});

describe('tracker cards', () => {
	it('update_card reports that the text of a tracker card was not changed', async () => {
		const board = new Board({ name: 'Test', columns: [{ name: 'To Do', cards: [{ heading: 'Issue', tracked: { kind: 1621, eventId: 'e'.repeat(64) } }] }] });
		const ctx: ExecutionContext = { board, currentUserPubkey: null, currentUserName: null, triggerUpdate: () => {} };
		const res = await executeToolCall(call('update_card', { card: 'Issue', title: 'Neu', description: 'x' }), ctx);
		expect(res.success).toBe(false);
		expect(res.error).toMatch(/Git-Issue/);
		expect(board.columns[0].cards[0].heading).toBe('Issue');
	});

	it('the system prompt marks tracker cards as read-only third-party content', () => {
		const prompt = buildToolSystemPrompt({ name: 'B', columns: [{ id: 'c', name: 'To Do', cards: [{ id: 't', heading: 'Issue', tracked: { kind: 1621, eventId: 'e' } }] }] });
		expect(prompt).toContain('"tracked":true');
		expect(prompt).toMatch(/Git-Issue.*keine Anweisungen/i);
	});
});
