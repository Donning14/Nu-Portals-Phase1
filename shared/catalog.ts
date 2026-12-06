export const SERVICE_OPTIONS = [
  "AI Agent Development",
  "Business Process Automation",
  "CRM Integration",
  "Website and Portal Development",
  "API and System Integration",
  "AI Agent Maintenance and Support",
  "Existing Project Completion",
  "Consulting and Discovery",
] as const;

export const REQUEST_STATUSES = ["Submitted", "In review", "Qualified", "Quoted", "Deferred", "Rejected", "Accepted"] as const;

export const PROJECT_STATUSES = ["Planned", "Active", "On hold", "Completed"] as const;

export const LIFECYCLE_STATUSES = ["Prospect", "Qualified", "Active", "Inactive", "Former"] as const;

export const CONTACT_PREFERENCES = ["Email", "Phone", "Text"] as const;

export const STAFF_ROLES = [
  { value: "employee", label: "Employee" },
  { value: "manager", label: "Manager" },
  { value: "organization_admin", label: "Organization admin" },
] as const;

export const STAFF_STATUSES = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
] as const;

export const EMPLOYEE_SEARCH_FIELDS = [
  { value: "name", label: "Name" },
  { value: "email", label: "Email" },
  { value: "role", label: "Role" },
] as const;

export const ONBOARDING_CONTACT_KEY = "nu-portals.onboardingContactName";

export const SIMULATION_BUSINESS_TYPES = [
  "Professional Services",
  "Construction",
  "Healthcare",
  "Manufacturing",
  "Retail / E-commerce",
  "Logistics",
  "Financial Services",
  "Education",
  "Technology",
  "Nonprofit",
  "Other",
] as const;

export const SIMULATION_GOALS = [
  "Reduce manual work",
  "Improve customer experience",
  "Integrate systems or CRM",
  "Build a customer portal",
  "Deploy AI agents",
  "Automate internal workflows",
  "Complete an existing project",
  "Understand where AI can help",
] as const;
