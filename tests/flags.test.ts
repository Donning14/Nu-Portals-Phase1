import { describe, expect, it } from 'vitest';
import { isAiDiscoveryApiPath, isAiDiscoveryEnabled } from '../shared/flags';

describe('AI discovery feature flag', () => {
  it('is off unless explicitly true or 1', () => {
    expect(isAiDiscoveryEnabled(undefined)).toBe(false);
    expect(isAiDiscoveryEnabled({})).toBe(false);
    expect(isAiDiscoveryEnabled({ AI_DISCOVERY_ENABLED: 'false' })).toBe(false);
    expect(isAiDiscoveryEnabled({ AI_DISCOVERY_ENABLED: 'TRUE' })).toBe(true);
    expect(isAiDiscoveryEnabled({ AI_DISCOVERY_ENABLED: '1' })).toBe(true);
  });

  it('gates discovery APIs and leaves health and existing account APIs ungated', () => {
    expect(isAiDiscoveryApiPath('/api/simulations')).toBe(true);
    expect(isAiDiscoveryApiPath('/discovery/guest/sessions')).toBe(true);
    expect(isAiDiscoveryApiPath('/api/knowledge/search')).toBe(true);
    expect(isAiDiscoveryApiPath('/api/health')).toBe(false);
    expect(isAiDiscoveryApiPath('/api/clerk-webhook')).toBe(false);
    expect(isAiDiscoveryApiPath('/api/me')).toBe(false);
    expect(isAiDiscoveryApiPath('/api/onboarding')).toBe(false);
    expect(isAiDiscoveryApiPath('/api/business-profile')).toBe(false);
  });
});
