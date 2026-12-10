import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../../shared/knowledge';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function embedWithOpenAI(texts: string[], apiKey: string, fetchImpl: typeof fetch = fetch) {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetchImpl('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: EMBEDDING_MODEL,
          input: texts,
          dimensions: EMBEDDING_DIMENSIONS,
        }),
      });
      const payload = await response.json().catch(() => ({})) as { data?: { embedding: number[] }[]; error?: { message?: string } };
      if (!response.ok) throw new Error(payload.error?.message || `Embedding request failed (${response.status})`);
      const vectors = (payload.data || []).map((item) => item.embedding);
      if (vectors.length !== texts.length) throw new Error('Embedding response count mismatch');
      return vectors;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await sleep(200 * 2 ** attempt);
    }
  }
  throw lastError || new Error('Embedding request failed');
}

export function deterministicEmbedding(text: string) {
  const values = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (let i = 0; i < text.length; i += 1) {
    const index = (text.charCodeAt(i) + i * 17) % EMBEDDING_DIMENSIONS;
    values[index] += 1;
  }
  const magnitude = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0)) || 1;
  return values.map((value) => value / magnitude);
}
