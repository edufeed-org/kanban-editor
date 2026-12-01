import { describe, it, expect, vi } from 'vitest';
import { publishBoardToEdufeed, suggestAmbMetadata } from './ambPublisher';
import { llmRequest } from '$lib/agent/llmRequest';

vi.mock('$lib/agent/llmRequest', () => ({ llmRequest: vi.fn().mockResolvedValue({}) }));
vi.mock('./vocabularyLoader', async (orig) => ({
  ...(await orig<object>()),
  loadAllVocabularies: vi.fn().mockResolvedValue({ audience: [], educationalLevel: [], learningResourceType: [], about: [] })
}));

describe('ambPublisher publish gate', () => {
  it('refuses to publish when board is not published', async () => {
    const mockBoard: any = {
      getContextData: (full = false) => ({ publishState: 'private', id: 'board-1' }),
      id: 'board-1'
    };

    const res = await publishBoardToEdufeed(mockBoard as any, { pubkey: 'pk' });
    expect(res.success).toBe(false);
    expect(res.error).toBeTruthy();
    // Error message is in German and mentions "Veröffentlicht"
    expect(String(res.error).toLowerCase()).toContain('veröffentlicht');
  });
});

describe('suggestAmbMetadata', () => {
  it('sends no text of tracker cards to the LLM', async () => {
    const board: any = {
      getContextData: () => ({
        name: 'B', description: '', tags: [],
        columns: [{ name: 'Todo', cards: [
          { heading: 'Normal heading', content: 'normal body' },
          { heading: 'Secret issue heading', content: 'secret issue body', tracked: { kind: 1621, eventId: 'e' } }
        ] }]
      })
    };
    await suggestAmbMetadata(board);
    const sent = JSON.stringify(vi.mocked(llmRequest).mock.calls[0][0]);
    expect(sent).toContain('Normal heading');
    expect(sent).not.toContain('Secret issue');
  });
});
