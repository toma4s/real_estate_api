export const ROLES = ['ADMIN', 'AGENT', 'OWNER', 'TENANT', 'VENDOR'] as const;
export type Role = (typeof ROLES)[number];

/** Roles a person may choose for themselves at registration (PRD Module 1, architecture 6.1). */
export const SELF_SERVICE_ROLES = [
  'OWNER',
  'TENANT',
] as const satisfies readonly Role[];
export type SelfServiceRole = (typeof SELF_SERVICE_ROLES)[number];

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}
