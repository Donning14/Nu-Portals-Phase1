import { cosineSimilarity, RETRIEVAL_LIMIT, RETRIEVAL_MIN_SIMILARITY } from '../../shared/knowledge';

export type RetrievedChunk = {
  documentKey: string;
  version: number;
  title: string;
  excerpt: string;
  ordinal: number;
  similarity: number;
};

export async function retrievePublishedChunks(
  embedQuery: (text: string) => Promise<number[]>,
  query: string,
  published: Array<{ documentKey: string; version: number; title: string; ordinal: number; content: string; embedding: number[] }>,
  options: { limit?: number; minSimilarity?: number } = {},
): Promise<RetrievedChunk[]> {
  const vector = await embedQuery(query);
  const limit = options.limit ?? RETRIEVAL_LIMIT;
  const minSimilarity = options.minSimilarity ?? RETRIEVAL_MIN_SIMILARITY;
  return published
    .map((row) => ({
      documentKey: row.documentKey,
      version: row.version,
      title: row.title,
      excerpt: row.content.slice(0, 600),
      ordinal: row.ordinal,
      similarity: cosineSimilarity(vector, row.embedding),
    }))
    .filter((row) => row.similarity >= minSimilarity)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

type Sql = { query: (text: string, params?: unknown[]) => Promise<unknown> };

function rows<T>(result: unknown): T[] {
  const value = result as { rows?: T[] } | T[];
  return Array.isArray(value) ? value : value.rows || [];
}

export async function retrieveFromDatabase(
  sql: Sql,
  queryEmbedding: number[],
  options: { limit?: number; minSimilarity?: number } = {},
): Promise<RetrievedChunk[]> {
  const limit = options.limit ?? RETRIEVAL_LIMIT;
  const minSimilarity = options.minSimilarity ?? RETRIEVAL_MIN_SIMILARITY;
  const vector = `[${queryEmbedding.join(',')}]`;
  const found = rows<{
    documentKey: string;
    version: number;
    title: string;
    excerpt: string;
    ordinal: number;
    distance: number;
  }>(await sql.query(
    `SELECT d.document_key AS "documentKey", d.version, d.title, left(c.content, 600) AS excerpt, c.ordinal,
            (c.embedding <=> $1::vector) AS distance
     FROM knowledge_chunks c
     JOIN knowledge_documents d ON d.id = c.document_id
     WHERE d.status = 'published'
     ORDER BY c.embedding <=> $1::vector
     LIMIT $2`,
    [vector, limit],
  ));
  return found
    .map((row) => ({
      ...row,
      similarity: 1 - Number(row.distance),
    }))
    .filter((row) => row.similarity >= minSimilarity);
}
