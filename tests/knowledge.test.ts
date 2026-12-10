import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canIngestKnowledge, chunkKnowledge, parseKnowledgeMarkdown, RETRIEVAL_LIMIT } from '../shared/knowledge';
import { createMemoryKnowledgeStore, ingestKnowledgeMarkdown } from '../server/knowledge/ingest';
import { retrievePublishedChunks } from '../server/knowledge/retrieve';
import { deterministicEmbedding } from '../server/knowledge/embed';

const approved = readFileSync('tests/fixtures/knowledge/INQ-001.md', 'utf8');
const draft = readFileSync('tests/fixtures/knowledge/DRAFT-001.md', 'utf8');
const embed = async (texts: string[]) => texts.map(deterministicEmbedding);

describe('knowledge metadata and chunking', () => {
  it('parses required metadata and refuses drafts', async () => {
    const parsed = await parseKnowledgeMarkdown(approved);
    expect(parsed.frontmatter.id).toBe('INQ-001');
    expect(parsed.frontmatter.status).toBe('approved');
    expect(canIngestKnowledge(parsed.frontmatter.status)).toBe(true);
    expect(canIngestKnowledge('draft')).toBe(false);
    expect(canIngestKnowledge('retired')).toBe(false);
    const draftParsed = await parseKnowledgeMarkdown(draft);
    expect(canIngestKnowledge(draftParsed.frontmatter.status)).toBe(false);
  });

  it('chunks by headings into overlapping sections', async () => {
    const parsed = await parseKnowledgeMarkdown(approved);
    const chunks = chunkKnowledge(parsed.body, parsed.title);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].ordinal).toBe(0);
    expect(chunks.some((chunk) => chunk.content.includes('Discovery questions'))).toBe(true);
  });
});

describe('knowledge ingestion', () => {
  it('skips unapproved documents', async () => {
    const store = createMemoryKnowledgeStore();
    const result = await ingestKnowledgeMarkdown(draft, store, embed);
    expect(result.action).toBe('skipped_unapproved');
    expect(store.documents).toHaveLength(0);
  });

  it('is idempotent for the same hash and does not duplicate chunks', async () => {
    const store = createMemoryKnowledgeStore();
    const first = await ingestKnowledgeMarkdown(approved, store, embed);
    const second = await ingestKnowledgeMarkdown(approved, store, embed);
    expect(first.action).toBe('published');
    expect(second.action).toBe('skipped_duplicate');
    expect(store.documents.filter((row) => row.status === 'published')).toHaveLength(1);
    expect(store.chunks).toHaveLength(first.chunkCount || 0);
  });

  it('keeps the previous published version when publish fails', async () => {
    const store = createMemoryKnowledgeStore();
    const first = await ingestKnowledgeMarkdown(approved, store, embed);
    expect(first.action).toBe('published');
    const failing = createMemoryKnowledgeStore(true);
    failing.documents.push(...store.documents.map((row) => ({ ...row })));
    failing.chunks.push(...store.chunks.map((row) => ({ ...row })));
    const nextVersion = approved.replace('version: 1', 'version: 2').replace('Delayed replies', 'Delayed replies and voicemail');
    await expect(ingestKnowledgeMarkdown(nextVersion, failing, embed)).rejects.toThrow('EMBEDDING_PUBLISH_FAILED');
    expect(failing.documents.find((row) => row.version === 1)?.status).toBe('published');
    expect(failing.documents.find((row) => row.version === 2)?.status).toBe('approved');
    expect(failing.documents.filter((row) => row.status === 'published')).toHaveLength(1);
  });
});

describe('knowledge retrieval', () => {
  it('returns only published chunks and ranks inquiry content', async () => {
    const store = createMemoryKnowledgeStore();
    await ingestKnowledgeMarkdown(approved, store, embed);
    await ingestKnowledgeMarkdown(draft, store, embed);
    const published = store.documents
      .filter((doc) => doc.status === 'published')
      .flatMap((doc) => store.chunks.filter((chunk) => chunk.documentId === doc.id).map((chunk) => ({
        documentKey: doc.documentKey,
        version: doc.version,
        title: 'Slow customer inquiry response',
        ordinal: chunk.ordinal,
        content: chunk.content,
        embedding: chunk.embedding,
      })));
    const hits = await retrievePublishedChunks(
      async (text) => deterministicEmbedding(text),
      'weekly inquiry volume and slow replies',
      published,
      { minSimilarity: 0.05 },
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(RETRIEVAL_LIMIT);
    expect(hits[0].documentKey).toBe('INQ-001');
  });
});
