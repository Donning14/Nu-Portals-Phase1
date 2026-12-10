export const ROLE_PERMISSIONS: Record<string, string[]> = {
  executive: ['*'],
  organization_admin: ['*'],
  manager: ['home', 'about', 'contact', 'preferences', 'services', 'ai-simulation', 'app'],
  employee: ['home', 'about', 'contact', 'preferences', 'services', 'ai-simulation', 'app'],
  customer: ['home', 'about', 'contact', 'preferences', 'services', 'ai-simulation', 'app'],
  user: ['home', 'about', 'contact', 'preferences', 'services', 'ai-simulation'],
};

export const DEFAULT_ROLE = 'user';

export const PUBLIC_PAGES = ['', 'login', 'signup', 'sign-in', 'sign-up', 'about', 'services', 'contact', 'ai-simulation', 'communication-preferences'];

export function canAccess(role: string, pagePath: string): boolean {
  const allowed = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS[DEFAULT_ROLE];
  if (allowed.includes('*')) return true;
  const normalized = pagePath.replace(/^\/+|\/+$/g, '').split('/')[0];
  return allowed.includes(normalized);
}

export function isPublicPage(pagePath: string): boolean {
  const normalized = pagePath.replace(/^\/+|\/+$/g, '').split('/')[0];
  return PUBLIC_PAGES.includes(normalized);
}
