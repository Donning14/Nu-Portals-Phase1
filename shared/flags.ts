export function isAiDiscoveryEnabled(env: { AI_DISCOVERY_ENABLED?: string } | undefined) {
  const value = env?.AI_DISCOVERY_ENABLED?.trim().toLowerCase();
  return value === 'true' || value === '1';
}

export function isAiDiscoveryApiPath(path: string) {
  const normalized = path.startsWith('/api') ? path : `/api${path}`;
  return (
    normalized === '/api/simulations'
    || normalized.startsWith('/api/simulations/')
    || normalized.startsWith('/api/discovery/')
    || normalized.startsWith('/api/knowledge/')
  );
}
