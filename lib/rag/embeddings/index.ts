import OpenAI from 'openai';

// Provider limits: 2,048 inputs and 300,000 tokens per request, 8,192 tokens per input.
// Tokens are estimated as UTF-8 bytes. A token covers at least one byte, so this can
// only overestimate, including for CJK text and emoji, where characters-per-token
// rules of thumb are too low.
const MAX_INPUTS_PER_REQUEST = 512;
const MAX_TOKENS_PER_REQUEST = 250_000;
const MAX_TOKENS_PER_INPUT = 8_000;

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return client;
}

/** Embed a single text string */
export async function embedText(text: string): Promise<number[]> {
  const res = await getClient().embeddings.create({
    model: 'text-embedding-3-small',
    input: text,
  });
  return res.data[0].embedding;
}

/** Cut text to a UTF-8 byte length without splitting a character. */
function truncateToBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  // 10xxxxxx marks the inside of a multi-byte character.
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end);
}

/** Group texts, in order, into requests that respect the provider limits. */
export function batchTextsForEmbedding(texts: string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let batchTokens = 0;

  for (const text of texts) {
    const input = truncateToBytes(text, MAX_TOKENS_PER_INPUT);
    const tokens = Buffer.byteLength(input, 'utf8');
    if (batch.length > 0 && (batch.length >= MAX_INPUTS_PER_REQUEST || batchTokens + tokens > MAX_TOKENS_PER_REQUEST)) {
      batches.push(batch);
      batch = [];
      batchTokens = 0;
    }
    batch.push(input);
    batchTokens += tokens;
  }

  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Embed multiple texts, returning one embedding per text in the same order */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const results: number[][] = [];

  for (const batch of batchTextsForEmbedding(texts)) {
    const res = await getClient().embeddings.create({
      model: 'text-embedding-3-small',
      input: batch,
    });
    if (res.data.length !== batch.length) {
      throw new Error(`Embedding provider returned ${res.data.length} embeddings for ${batch.length} inputs`);
    }
    for (const d of res.data) {
      results.push(d.embedding);
    }
  }

  return results;
}
