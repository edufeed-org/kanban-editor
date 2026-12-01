import { describe, it, expect, vi } from 'vitest';

vi.mock('./oerClient.js', () => ({ searchOer: vi.fn() }));

import { searchOer } from './oerClient.js';
import { executeSearchOerForCard } from './oerContextTool';

describe('executeSearchOerForCard', () => {
	it('refuses tracker cards and does not call the search client', async () => {
		const card = { id: 't', heading: 'Issue', content: 'text', tracked: { id: 'x' } };
		const board = { findCardAndColumn: () => ({ card, column: { name: 'Mathe' } }) };
		const r = await executeSearchOerForCard({ cardId: 't' }, { board } as any);
		expect(r.success).toBe(false);
		expect(r.error).toContain('Git-Issue');
		expect(searchOer).not.toHaveBeenCalled();
	});
});
