import { z } from 'zod';

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 1536;
export const RETRIEVAL_LIMIT = 5;
export const RETRIEVAL_MIN_SIMILARITY = 0.3;
export const CHUNK_MIN_TOKENS = 350;
export const CHUNK_MAX_TOKENS = 600;
export const CHUNK_OVERLAP_TOKENS = 50;

export const knowledgeFrontmatterSchema = z.object({
  id: z.string().trim().min(2).max(80).regex(/^[A-Z0-9][A-Z0-9-]+$/),
  version: z.coerce.number().int().positive(),
  status: z.enum(['draft', 'approved', 'published', 'retired']),
  category: z.string().trim().min(2).max(80),
  industry: z.string().trim().min(2).max(80).optional(),
  industries: z.array(z.string().trim().min(2).max(80)).optional(),
  source: z.string().trim().min(2).max(300),
  source_uri: z.string().url().optional(),
  review_date: z.string().trim().max(40).optional(),
  limitations: z.string().trim().max(500).optional(),
  title: z.string().trim().min(2).max(200).optional(),
});

export type KnowledgeFrontmatter = z.infer<typeof knowledgeFrontmatterSchema>;

export type ParsedKnowledgeDocument = {
  frontmatter: KnowledgeFrontmatter;
  title: string;
  body: string;
  contentHash: string;
  industries: string[];
};

export type KnowledgeChunk = {
  ordinal: number;
  content: string;
  tokenEstimate: number;
};

export function estimateTokens(text: string) {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

export function normalizeKnowledgeContent(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().toLowerCase();
}

export async function hashKnowledgeContent(text: string) {
  const bytes = new TextEncoder().encode(normalizeKnowledgeContent(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

export async function parseKnowledgeMarkdown(raw: string): Promise<ParsedKnowledgeDocument> {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) throw new Error('Knowledge document is missing YAML frontmatter');
  const data: Record<string, unknown> = {};
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    data[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  const frontmatter = knowledgeFrontmatterSchema.parse(data);
  const body = match[2].trim();
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const title = frontmatter.title || heading || frontmatter.id;
  const industries = frontmatter.industries || (frontmatter.industry ? [frontmatter.industry] : []);
  return {
    frontmatter,
    title,
    body,
    contentHash: await hashKnowledgeContent(`${frontmatter.id}\n${frontmatter.version}\n${body}`),
    industries,
  };
}

export function canIngestKnowledge(status: KnowledgeFrontmatter['status']) {
  return status === 'approved' || status === 'published';
}

export function chunkKnowledge(body: string, title: string) {
  const sections = splitSections(body, title);
  const packed: string[] = [];
  let current = '';
  for (const section of sections) {
    if (estimateTokens(section) > CHUNK_MAX_TOKENS) {
      if (current) packed.push(current.trim());
      current = '';
      packed.push(...splitOversized(section));
      continue;
    }
    const combined = current ? `${current}\n\n${section}` : section;
    if (current && estimateTokens(combined) > CHUNK_MAX_TOKENS) {
      packed.push(current.trim());
      current = overlapPrefix(current) + section;
    } else {
      current = combined;
    }
  }
  if (current.trim()) packed.push(current.trim());
  return packed.map((content, ordinal) => ({
    ordinal,
    content,
    tokenEstimate: estimateTokens(content),
  })) satisfies KnowledgeChunk[];
}

function splitSections(body: string, title: string) {
  const parts = body.split(/^##\s+/m).map((part, index) => {
    const trimmed = part.trim();
    if (!trimmed) return '';
    if (index === 0 && trimmed.startsWith('# ')) return trimmed;
    return `## ${trimmed}`;
  }).filter(Boolean);
  if (!parts.length) return [`# ${title}`];
  if (!parts[0].startsWith('# ')) parts[0] = `# ${title}\n\n${parts[0]}`;
  return parts;
}

function splitOversized(section: string) {
  const paragraphs = section.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    const combined = current ? `${current}\n\n${paragraph}` : paragraph;
    if (current && estimateTokens(combined) > CHUNK_MAX_TOKENS) {
      chunks.push(current.trim());
      current = overlapPrefix(current) + paragraph;
    } else {
      current = combined;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function overlapPrefix(text: string) {
  const overlapChars = CHUNK_OVERLAP_TOKENS * 4;
  const slice = text.slice(-overlapChars).trim();
  return slice ? `${slice}\n\n` : '';
}

export function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (!magA || !magB) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

export function formatVectorLiteral(values: number[]) {
  if (values.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`Embedding must have ${EMBEDDING_DIMENSIONS} dimensions`);
  }
  return `[${values.join(',')}]`;
}
