import {describe,it,expect} from 'vitest';import {canInvite,onboardingSchema} from '../shared/validation';import {canAccess} from '../shared/permissions';import {authorize,type Resource,type Subject} from '../shared/access';
describe('organization-scoped invitation permission',()=>{it('denies customer and employee',()=>{expect(canInvite(['customer'])).toBe(false);expect(canInvite(['employee'])).toBe(false)});it('allows organization administrator',()=>expect(canInvite(['organization_admin'])).toBe(true));it('allows platform administrator',()=>expect(canInvite([],true)).toBe(true))});
describe('onboarding validation',()=>{it('rejects missing business details',()=>expect(onboardingSchema.safeParse({organizationName:'Test'}).success).toBe(false))});
describe('portal page authorization',()=>{it('lets a signed-in customer open engagement pages',()=>{expect(canAccess('customer','/app/quotes/new')).toBe(true);expect(canAccess('user','/app/requests/req-1')).toBe(true);expect(canAccess('employee','/app/projects/prj-1')).toBe(true);expect(canAccess('customer','/app/agreements/agr-1')).toBe(true);expect(canAccess('employee','/app/employees')).toBe(true);expect(canAccess('customer','/app/employees')).toBe(false)});it('keeps internal administration away from customer roles',()=>{expect(canAccess('customer','/app/admin/requests')).toBe(false);expect(canAccess('user','/app/admin/customers')).toBe(false);expect(canAccess('employee','/app/admin/requests')).toBe(false);expect(canAccess('executive','/app/admin/customers')).toBe(true);expect(canAccess('executive','/app/admin')).toBe(true);expect(canAccess('customer','/app/admin')).toBe(false);expect(canAccess('employee','/app/admin')).toBe(false)});it('lets anyone open the public AI Simulation page',()=>{expect(canAccess('user','/ai-simulation')).toBe(true);expect(canAccess('customer','/ai-simulation')).toBe(true)})});
describe('engagement API validation',()=>{it('rejects an inquiry honeypot and an empty profile patch',async()=>{const {inquirySchema,profilePatchSchema,quoteRequestPatchSchema,simulationIntakeSchema}=await import('../shared/validation');expect(inquirySchema.safeParse({topic:'Services',message:'I want to learn about automation for my business.',contactPreference:'email',contactName:'Ada',contactEmail:'ada@example.com',websiteConfirm:'http://spam.example'}).success).toBe(false);expect(profilePatchSchema.safeParse({}).success).toBe(false);expect(quoteRequestPatchSchema.safeParse({status:'accepted',title:'changed'}).success).toBe(false);expect(simulationIntakeSchema.safeParse({businessType:'Technology',goals:['Deploy AI agents'],details:'We still use spreadsheets for intake.'}).success).toBe(true);expect(simulationIntakeSchema.safeParse({businessType:'Technology',goals:[]}).success).toBe(false);expect(simulationIntakeSchema.safeParse({businessType:'Technology',goals:['Deploy AI agents'],websiteConfirm:'http://spam.example'}).success).toBe(false);expect(simulationIntakeSchema.safeParse({sessionId:'11111111-1111-1111-1111-111111111111',details:'What systems would you automate first?'}).success).toBe(true);expect(simulationIntakeSchema.safeParse({sessionId:'11111111-1111-1111-1111-111111111111',details:''}).success).toBe(false)})});
const customer: Subject = { isPlatformAdmin: false, isInternalAdmin: false, isInternalManager: false, isInternalEmployee: false };
const employee: Subject = { ...customer, isInternalEmployee: true };
const manager: Subject = { ...customer, isInternalManager: true };
const admin: Subject = { ...customer, isPlatformAdmin: true, isInternalAdmin: true };
const org = (flags: Partial<Resource> = {}): Resource => ({ organizationIsActive: true, organizationIsInternal: false, customerOfOrg: false, permittedOnOrg: false, employeeAssigned: false, managerAuthorized: false, ...flags });
describe('protected operation matrix', () => {
  it('lets a customer act only inside their own organization', () => {
    const own = org({ customerOfOrg: true });
    expect(authorize('create_quote_request', customer, own).ok).toBe(true);
    expect(authorize('view_request', customer, own).ok).toBe(true);
    expect(authorize('view_project', customer, own).ok).toBe(true);
    expect(authorize('edit_project', customer, own, ['description']).ok).toBe(false);
    expect(authorize('upload_agreement', customer, own).ok).toBe(false);
    expect(authorize('verify_agreement', customer, own).ok).toBe(false);
    expect(authorize('convert_customer', customer, own).ok).toBe(false);
  });
  it('limits an employee to assigned work and assigned fields', () => {
    const assigned = org({ employeeAssigned: true });
    const unassigned = org();
    expect(authorize('view_request', employee, assigned).ok).toBe(true);
    expect(authorize('view_request', employee, unassigned).ok).toBe(false);
    expect(authorize('view_project', employee, assigned).ok).toBe(true);
    expect(authorize('view_project', employee, unassigned).ok).toBe(false);
    expect(authorize('edit_project', employee, assigned, ['description']).ok).toBe(true);
    expect(authorize('edit_project', employee, assigned, ['status']).ok).toBe(false);
    expect(authorize('update_request', employee, assigned, ['assignedPmUserId']).ok).toBe(false);
    expect(authorize('upload_agreement', employee, assigned).ok).toBe(false);
    expect(authorize('verify_agreement', employee, assigned).ok).toBe(false);
  });
  it('lets a project manager act on authorized work but not assign or verify', () => {
    const authorized = org({ managerAuthorized: true });
    expect(authorize('view_request', manager, authorized).ok).toBe(true);
    expect(authorize('view_project', manager, authorized).ok).toBe(true);
    expect(authorize('view_project', manager, org()).ok).toBe(false);
    expect(authorize('edit_project', manager, authorized, ['status', 'scopeOfWork']).ok).toBe(true);
    expect(authorize('edit_project', manager, authorized, ['projectManagerUserId']).ok).toBe(false);
    expect(authorize('update_request', manager, authorized, ['assignedPmUserId']).ok).toBe(false);
    expect(authorize('upload_agreement', manager, authorized).ok).toBe(true);
    expect(authorize('upload_agreement', manager, org()).ok).toBe(false);
    expect(authorize('verify_agreement', manager, authorized).ok).toBe(false);
    expect(authorize('convert_customer', manager, authorized).ok).toBe(false);
  });
  it('lets a Nu-Portals admin manage the customer portfolio', () => {
    const portfolio = org();
    expect(authorize('create_quote_request', admin, portfolio).ok).toBe(true);
    expect(authorize('view_request', admin, portfolio).ok).toBe(true);
    expect(authorize('update_request', admin, portfolio, ['assignedPmUserId']).ok).toBe(true);
    expect(authorize('view_project', admin, portfolio).ok).toBe(true);
    expect(authorize('edit_project', admin, portfolio, ['projectManagerUserId', 'status']).ok).toBe(true);
    expect(authorize('upload_agreement', admin, portfolio).ok).toBe(true);
    expect(authorize('verify_agreement', admin, portfolio).ok).toBe(true);
    expect(authorize('convert_customer', admin, portfolio).ok).toBe(true);
    expect(authorize('view_request', admin, org({ organizationIsInternal: true })).ok).toBe(false);
  });
  it('lets permitted staff view and update the employee directory', () => {
    const permitted = org({ permittedOnOrg: true });
    expect(authorize('view_employees', employee, org({ organizationIsInternal: true })).ok).toBe(true);
    expect(authorize('view_employees', employee, org()).ok).toBe(false);
    expect(authorize('manage_employees', employee, permitted).ok).toBe(true);
    expect(authorize('manage_employees', customer, org()).ok).toBe(false);
    expect(authorize('view_employees', admin, org()).ok).toBe(true);
  });
});
describe('employee directory validation', () => {
  it('accepts searchable fields and editable employee patches', async () => {
    const { employeeListSchema, employeePatchSchema } = await import('../shared/validation');
    expect(employeeListSchema.safeParse({ field: 'email', q: 'ada@' }).success).toBe(true);
    expect(employeeListSchema.safeParse({ field: 'phone' }).success).toBe(false);
    expect(employeePatchSchema.safeParse({ role: 'manager', status: 'inactive' }).success).toBe(true);
    expect(employeePatchSchema.safeParse({ role: 'customer' }).success).toBe(false);
    expect(employeePatchSchema.safeParse({}).success).toBe(false);
  });
});
describe('staff invitation validation', () => {
  it('requires a staff role and accepts an optional organization', async () => {
    const { inviteSchema } = await import('../shared/validation');
    expect(inviteSchema.safeParse({ email: 'ada@example.com' }).success).toBe(false);
    expect(inviteSchema.safeParse({ email: 'ada@example.com', role: 'customer' }).success).toBe(false);
    expect(inviteSchema.safeParse({ email: 'ada@example.com', role: 'employee' }).success).toBe(true);
    expect(inviteSchema.safeParse({ email: 'ada@example.com', role: 'manager', organizationId: '11111111-1111-1111-1111-111111111111' }).success).toBe(true);
    expect(inviteSchema.safeParse({ email: 'ada@example.com', role: 'organization_admin' }).success).toBe(true);
  });
});
