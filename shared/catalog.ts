export const STAFF_ROLES = [
  { value: 'employee', label: 'Employee' },
  { value: 'manager', label: 'Manager' },
  { value: 'organization_admin', label: 'Organization admin' },
] as const;

export const STAFF_STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
] as const;

export const EMPLOYEE_SEARCH_FIELDS = [
  { value: 'name', label: 'Name' },
  { value: 'email', label: 'Email' },
  { value: 'role', label: 'Role' },
] as const;

export const ONBOARDING_CONTACT_KEY = 'nu-portals.onboardingContactName';

export const EMPLOYEE_RANGE_OPTIONS = [
  { value: '1-10', label: '1–10 employees' },
  { value: '11-50', label: '11–50 employees' },
  { value: '51-200', label: '51–200 employees' },
  { value: '201-500', label: '201–500 employees' },
  { value: '500+', label: '500+ employees' },
] as const;

export const AI_MATURITY_OPTIONS = [
  { value: 'none', label: 'Not using AI yet' },
  { value: 'exploring', label: 'Exploring' },
  { value: 'piloting', label: 'Piloting' },
  { value: 'in-production', label: 'In production' },
] as const;

export const SIMULATION_BUSINESS_TYPES = [
  'Professional Services',
  'Construction',
  'Healthcare',
  'Manufacturing',
  'Retail / E-commerce',
  'Logistics',
  'Financial Services',
  'Education',
  'Technology',
  'Nonprofit',
  'Other',
] as const;

export const SIMULATION_GOALS = [
  'Reduce manual work',
  'Improve customer experience',
  'Integrate systems or CRM',
  'Build a customer portal',
  'Deploy AI agents',
  'Automate internal workflows',
  'Complete an existing project',
  'Understand where AI can help',
] as const;
