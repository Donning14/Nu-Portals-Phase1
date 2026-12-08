import {
  canIngestKnowledge,
  chunkKnowledge,
  formatVectorLiteral,
  parseKnowledgeMarkdown,
  EMBEDDING_MODEL,
  type KnowledgeChunk,
  type ParsedKnowledgeDocument,
} from '../../shared/knowledge';

export type Embedder = (texts: string[]) => Promise<number[][]>;

export type StagedDocument = {
  id: string;
  documentKey: string;
  version: number;
  contentHash: string;
  status: string;
};

export type KnowledgeStore = {
  findByKeyVersion(documentKey: string, version: number): Promise<StagedDocument | undefined>;
  findPublished(documentKey: string): Promise<StagedDocument | undefined>;
  insertApproved(input: {
    documentKey: string;
    version: number;
    title: string;
    category: string;
    industries: string[];
    sourceUri: string | null;
    contentHash: string;
  }): Promise<StagedDocument>;
  replaceChunks(documentId: string, chunks: Array<KnowledgeChunk & { embedding: number[] }>, embeddingModel: string): Promise<void>;
  recordRun(documentId: string, status: string, errorCode?: string): Promise<void>;
  publish(documentId: string, documentKey: string): Promise<void>;
};

export type IngestResult = {
  documentKey: string;
  action: 'skipped_unapproved' | 'skipped_duplicate' | 'staged' | 'published';
  documentId?: string;
  chunkCount?: number;
};

export async function ingestKnowledgeMarkdown(
  raw: string,
  store: KnowledgeStore,
  embed: Embedder,
  options: { publish?: boolean } = {},
): Promise<IngestResult> {
  const parsed = await parseKnowledgeMarkdown(raw);
  return ingestParsedDocument(parsed, store, embed, options);
}

export async function ingestParsedDocument(
  parsed: ParsedKnowledgeDocument,
  store: KnowledgeStore,
  embed: Embedder,
  options: { publish?: boolean } = {},
): Promise<IngestResult> {
  const documentKey = parsed.frontmatter.id;
  if (!canIngestKnowledge(parsed.frontmatter.status)) {
    return { documentKey, action: 'skipped_unapproved' };
  }

  const existingVersion = await store.findByKeyVersion(documentKey, parsed.frontmatter.version);
  const published = await store.findPublished(documentKey);
  if (published?.contentHash === parsed.contentHash) {
    return { documentKey, action: 'skipped_duplicate', documentId: published.id, chunkCount: 0 };
  }
  if (existingVersion?.contentHash === parsed.contentHash) {
    if (existingVersion.status === 'published') {
      return { documentKey, action: 'skipped_duplicate', documentId: existingVersion.id, chunkCount: 0 };
    }
    if (options.publish !== false) {
      await store.publish(existingVersion.id, documentKey);
      await store.recordRun(existingVersion.id, 'published');
      return { documentKey, action: 'published', documentId: existingVersion.id, chunkCount: 0 };
    }
    return { documentKey, action: 'skipped_duplicate', documentId: existingVersion.id, chunkCount: 0 };
  }
  if (existingVersion?.status === 'published') {
    return { documentKey, action: 'skipped_duplicate', documentId: existingVersion.id, chunkCount: 0 };
  }

  const chunks = chunkKnowledge(parsed.body, parsed.title);
  const embeddings = await embed(chunks.map((chunk) => chunk.content));
  const staged = await store.insertApproved({
    documentKey,
    version: parsed.frontmatter.version,
    title: parsed.title,
    category: parsed.frontmatter.category,
    industries: parsed.industries,
    sourceUri: parsed.frontmatter.source_uri || null,
    contentHash: parsed.contentHash,
  });
  await store.replaceChunks(
    staged.id,
    chunks.map((chunk, index) => ({ ...chunk, embedding: embeddings[index] })),
    EMBEDDING_MODEL,
  );
  await store.recordRun(staged.id, 'staged');
  if (options.publish === false) {
    return { documentKey, action: 'staged', documentId: staged.id, chunkCount: chunks.length };
  }
  await store.publish(staged.id, documentKey);
  await store.recordRun(staged.id, 'published');
  return { documentKey, action: 'published', documentId: staged.id, chunkCount: chunks.length };
}

export function createMemoryKnowledgeStore(failPublish = false): KnowledgeStore & { documents: StagedDocument[]; chunks: Array<{ documentId: string; ordinal: number; content: string; embedding: number[] }> } {
  const documents: StagedDocument[] = [];
  const chunks: Array<{ documentId: string; ordinal: number; content: string; embedding: number[]; embeddingModel: string }> = [];
  const store: KnowledgeStore & { documents: StagedDocument[]; chunks: typeof chunks } = {
    documents,
    chunks,
    async findByKeyVersion(documentKey, version) {
      return documents.find((row) => row.documentKey === documentKey && row.version === version);
    },
    async findPublished(documentKey) {
      return documents.find((row) => row.documentKey === documentKey && row.status === 'published');
    },
    async insertApproved(input) {
      const existing = documents.find((row) => row.documentKey === input.documentKey && row.version === input.version);
      if (existing) {
        if (existing.status !== 'published') {
          existing.status = 'approved';
          existing.contentHash = input.contentHash;
        }
        return existing;
      }
      const row: StagedDocument = { id: crypto.randomUUID(), status: 'approved', ...input };
      documents.push(row);
      return row;
    },
    async replaceChunks(documentId, nextChunks, embeddingModel) {
      for (let i = chunks.length - 1; i >= 0; i -= 1) {
        if (chunks[i].documentId === documentId) chunks.splice(i, 1);
      }
      chunks.push(...nextChunks.map((chunk) => ({
        documentId,
        ordinal: chunk.ordinal,
        content: chunk.content,
        embedding: chunk.embedding,
        embeddingModel,
      })));
    },
    async recordRun() {},
    async publish(documentId, documentKey) {
      if (failPublish) throw new Error('EMBEDDING_PUBLISH_FAILED');
      const next = documents.find((row) => row.id === documentId);
      if (!next || next.status !== 'approved') throw new Error('DOCUMENT_NOT_READY');
      for (const row of documents) {
        if (row.documentKey === documentKey && row.status === 'published') row.status = 'retired';
      }
      next.status = 'published';
    },
  };
  return store;
}

export function logIngest(result: IngestResult) {
  console.log('knowledge ingest', {
    documentKey: result.documentKey,
    action: result.action,
    documentId: result.documentId,
    chunkCount: result.chunkCount,
  });
}

export { formatVectorLiteral };
