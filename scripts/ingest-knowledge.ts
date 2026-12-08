import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { neon } from '@neondatabase/serverless';
import { ingestKnowledgeMarkdown, logIngest } from '../server/knowledge/ingest';
import { createSqlKnowledgeStore } from '../server/knowledge/store';
import { embedWithOpenAI } from '../server/knowledge/embed';

function loadEnv(name: string) {
  if (process.env[name]) return process.env[name];
  for (const file of ['.dev.vars', '.env']) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (line.startsWith(`${name}=`)) return line.slice(name.length + 1).trim();
    }
  }
}

const root = process.env.KNOWLEDGE_ROOT;
if (!root) {
  console.log('KNOWLEDGE_ROOT is not set. Draft kit files will not be ingested.');
  process.exit(0);
}
const databaseUrl = loadEnv('DATABASE_URL');
if (!databaseUrl) throw new Error('DATABASE_URL required');
const openaiKey = loadEnv('OPENAI_API_KEY');
if (!openaiKey) throw new Error('OPENAI_API_KEY required to embed approved documents');

const files = readdirSync(root).filter((name) => name.endsWith('.md'));
const sql = neon(databaseUrl);
const store = createSqlKnowledgeStore({ query: (text, params) => sql.query(text, params) });

for (const file of files) {
  const raw = readFileSync(join(root, file), 'utf8');
  const result = await ingestKnowledgeMarkdown(raw, store, (texts) => embedWithOpenAI(texts, openaiKey));
  logIngest(result);
}
console.log(`Processed ${files.length} markdown files from a private knowledge root.`);
