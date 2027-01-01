import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.hoisted(() => vi.fn());

vi.mock('openai', () => ({
  default: class {
    embeddings = { create };
  },
}));

import { batchTextsForEmbedding, embedTexts } from '../../../../../lib/rag/embeddings/index.js';

const bytes = (texts: string[]) => texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0);

describe('batchTextsForEmbedding', () => {
  it.each([
    ['ASCII', 'a'.repeat(4000)],
    ['CJK', '汉'.repeat(3000)],
    ['emoji', '🦀'.repeat(1500)],
  ])('keeps every request and input under the provider limits for %s', (_name, text) => {
    const batches = batchTextsForEmbedding(Array.from({ length: 1200 }, () => text));

    expect(batches.flat()).toHaveLength(1200);
    for (const batch of batches) {
      // One token covers at least one byte, so bytes bound tokens from above.
      expect(bytes(batch)).toBeLessThanOrEqual(300_000);
      expect(batch.length).toBeLessThanOrEqual(2048);
    }
    for (const input of batches.flat()) expect(Buffer.byteLength(input)).toBeLessThanOrEqual(8192);
  });

  it('cuts long input at a character boundary and leaves short input alone', () => {
    const [[long, short]] = batchTextsForEmbedding(['汉'.repeat(4000), '短い']);
    expect(long).toBe('汉'.repeat(2666));
    expect(short).toBe('短い');
  });

  it('limits the number of inputs per request', () => {
    expect(batchTextsForEmbedding(Array.from({ length: 1000 }, () => 'x')).map((b) => b.length)).toEqual([512, 488]);
  });
});

describe('embedTexts', () => {
  beforeEach(() => {
    create.mockReset();
  });

  it('returns embeddings in input order across requests', async () => {
    create.mockImplementation(async ({ input }: { input: string[] }) => ({
      data: input.map((text) => ({ embedding: [Number(text.split('|')[0])] })),
    }));
    const texts = Array.from({ length: 200 }, (_, i) => `${i}|${'文'.repeat(2000)}`);

    expect(await embedTexts(texts)).toEqual(texts.map((_, i) => [i]));
    expect(create.mock.calls.length).toBeGreaterThan(1);
  });

  it('rejects a response with missing embeddings', async () => {
    create.mockResolvedValue({ data: [{ embedding: [1] }] });
    await expect(embedTexts(['a', 'b'])).rejects.toThrow('1 embeddings for 2 inputs');
  });

  it('sends no request for no input', async () => {
    expect(await embedTexts([])).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });
});
