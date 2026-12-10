import { formatVectorLiteral, EMBEDDING_MODEL, type KnowledgeChunk } from '../../shared/knowledge';
import type { KnowledgeStore, StagedDocument } from './ingest';

type Sql = {
  query: (text: string, params?: unknown[]) => Promise<unknown>;
};

function rows<T>(result: unknown): T[] {
  const value = result as { rows?: T[] } | T[];
  return Array.isArray(value) ? value : value.rows || [];
}

export function createSqlKnowledgeStore(sql: Sql): KnowledgeStore {
  return {
    async findByKeyVersion(documentKey, version) {
      const found = rows<StagedDocument>(await sql.query(
        `SELECT id, document_key AS "documentKey", version, content_hash AS "contentHash", status
         FROM knowledge_documents WHERE document_key = $1 AND version = $2`,
        [documentKey, version],
      ));
      return found[0];
    },
    async findPublished(documentKey) {
      const found = rows<StagedDocument>(await sql.query(
        `SELECT id, document_key AS "documentKey", version, content_hash AS "contentHash", status
         FROM knowledge_documents WHERE document_key = $1 AND status = 'published'`,
        [documentKey],
      ));
      return found[0];
    },
    async insertApproved(input) {
      const found = rows<StagedDocument>(await sql.query(
        `INSERT INTO knowledge_documents(document_key, version, title, category, industries, source_uri, content_hash, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'approved')
         ON CONFLICT (document_key, version) DO UPDATE SET
           title = EXCLUDED.title,
           category = EXCLUDED.category,
           industries = EXCLUDED.industries,
           source_uri = EXCLUDED.source_uri,
           content_hash = EXCLUDED.content_hash,
           status = CASE WHEN knowledge_documents.status = 'published' THEN knowledge_documents.status ELSE 'approved' END
         RETURNING id, document_key AS "documentKey", version, content_hash AS "contentHash", status`,
        [input.documentKey, input.version, input.title, input.category, input.industries, input.sourceUri, input.contentHash],
      ));
      if (!found[0]) throw new Error('Could not stage knowledge document');
      return found[0];
    },
    async replaceChunks(documentId, chunks: Array<KnowledgeChunk & { embedding: number[] }>, embeddingModel = EMBEDDING_MODEL) {
      await sql.query('DELETE FROM knowledge_chunks WHERE document_id = $1', [documentId]);
      for (const chunk of chunks) {
        await sql.query(
          `INSERT INTO knowledge_chunks(document_id, ordinal, content, embedding, embedding_model)
           VALUES ($1,$2,$3,$4::vector,$5)`,
          [documentId, chunk.ordinal, chunk.content, formatVectorLiteral(chunk.embedding), embeddingModel],
        );
      }
    },
    async recordRun(documentId, status, errorCode) {
      await sql.query(
        `INSERT INTO knowledge_ingestion_runs(document_id, status, finished_at, error_code)
         VALUES ($1,$2, now(), $3)`,
        [documentId, status, errorCode || null],
      );
    },
    async publish(documentId, documentKey) {
      const published = rows<{ id: string }>(await sql.query(
        `WITH ready AS (
           SELECT id FROM knowledge_documents WHERE id = $1 AND status IN ('approved','published')
         )
         UPDATE knowledge_documents d
         SET status = CASE
           WHEN d.id = (SELECT id FROM ready) THEN 'published'
           WHEN d.document_key = $2 AND d.status = 'published' AND d.id <> (SELECT id FROM ready) THEN 'retired'
           ELSE d.status
         END
         WHERE EXISTS (SELECT 1 FROM ready)
           AND (d.id = (SELECT id FROM ready) OR (d.document_key = $2 AND d.status = 'published'))
         RETURNING d.id`,
        [documentId, documentKey],
      ));
      if (!published.length) throw new Error('DOCUMENT_NOT_READY');
    },
  };
}
