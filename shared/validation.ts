import { z } from 'zod';
import { canInviteStaff } from './authorization';

export const staffRoles = ['employee', 'manager', 'organization_admin'] as const;
export const EMPLOYEE_RANGES = ['1-10', '11-50', '51-200', '201-500', '500+'] as const;
export const AI_MATURITY_LEVELS = ['none', 'exploring', 'piloting', 'in-production'] as const;
export const AI_CONSENT_POLICY_VERSION = 'discovery-ai-v1';

const optionalAddress = z.string().trim().max(200).optional().or(z.literal('')).transform((value) => value || undefined);
const textList = z.array(z.string().trim().min(2).max(120)).min(1).max(12);

export const REQUIRED_ONBOARDING_QUESTIONS = [
  'organizationName',
  'industry',
  'employeeRange',
  'services',
  'goals',
] as const;

export const onboardingSchema = z.object({
  organizationName: z.string().trim().min(2).max(150),
  contactName: z.string().trim().min(2).max(150),
  industry: z.string().trim().min(2).max(100),
  employeeRange: z.enum(EMPLOYEE_RANGES),
  services: z.string().trim().min(2).max(500),
  goals: textList,
  challenges: z.array(z.string().trim().min(2).max(200)).max(12).optional().default([]),
  currentTools: z.array(z.string().trim().min(2).max(120)).max(12).optional().default([]),
  aiMaturity: z.enum(AI_MATURITY_LEVELS).optional(),
  aiConsentGranted: z.boolean(),
  addressLine1: optionalAddress,
  city: optionalAddress,
  region: optionalAddress,
  postalCode: z.string().trim().max(30).optional().or(z.literal('')).transform((value) => value || undefined),
  country: optionalAddress,
  website: z.union([z.literal(''), z.string().url().max(200)]).optional().default(''),
});

export const profilePatchSchema = z.object({
  organizationId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
  employeeRange: z.enum(EMPLOYEE_RANGES).optional(),
  services: z.string().trim().min(2).max(500).optional(),
  goals: textList.optional(),
  challenges: z.array(z.string().trim().min(2).max(200)).max(12).optional(),
  currentTools: z.array(z.string().trim().min(2).max(120)).max(12).optional(),
  aiMaturity: z.enum(AI_MATURITY_LEVELS).optional(),
}).strict().refine((value) => (
  value.employeeRange !== undefined
  || value.services !== undefined
  || value.goals !== undefined
  || value.challenges !== undefined
  || value.currentTools !== undefined
  || value.aiMaturity !== undefined
), { message: 'No profile changes' });

export const consentSchema = z.object({
  organizationId: z.string().uuid(),
  policyVersion: z.string().trim().min(1).max(80).default(AI_CONSENT_POLICY_VERSION),
  granted: z.boolean(),
});

export const approveChangeSchema = z.object({
  expectedVersion: z.number().int().positive(),
});

export const inviteSchema = z.object({
  organizationId: z.string().uuid(),
  email: z.string().email().max(254),
  role: z.enum(staffRoles).default('employee'),
});

export const acceptInviteSchema = z.object({
  invitationId: z.string().uuid(),
});

export function canInvite(roles: string[], isPlatformAdmin = false) {
  return canInviteStaff(roles, isPlatformAdmin);
}

export function profileIsIncomplete(profile: {
  employeeRange?: string | null;
  services?: string | null;
  goals?: string[] | null;
}) {
  return !profile.employeeRange || !profile.services || !profile.goals?.length;
}
