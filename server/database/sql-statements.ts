export function splitSqlStatements(sql: string) {
  const statements: string[] = [];
  let buffer = '';
  let inDollar = false;
  let inSingle = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (!inSingle && ch === '$' && next === '$') {
      inDollar = !inDollar;
      buffer += '$$';
      i += 1;
      continue;
    }
    if (!inDollar && ch === "'") {
      inSingle = !inSingle;
      buffer += ch;
      continue;
    }
    if (!inDollar && !inSingle && ch === ';') {
      const statement = buffer.trim();
      if (statement && !statement.startsWith('--')) statements.push(statement);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  const tail = buffer.trim();
  if (tail && !tail.startsWith('--')) statements.push(tail);
  return statements.filter((statement) => statement.replace(/^--.*$/gm, '').trim().length > 0);
}

export const DISCOVERY_TABLES = [
  'business_profiles',
  'ai_consent_events',
  'discovery_sessions',
  'discovery_messages',
  'business_profile_facts',
  'profile_change_proposals',
  'profile_change_history',
  'knowledge_documents',
  'knowledge_chunks',
  'knowledge_ingestion_runs',
  'discovery_opportunities',
  'discovery_reports',
  'simulation_runs',
  'discovery_feedback',
  'consultation_requests',
  'webhook_receipts',
  'integration_outbox',
  'guest_discovery_sessions',
  'guest_discovery_messages',
] as const;
