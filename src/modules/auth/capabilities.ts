import type { Role } from '../../common/auth/roles.js';

/**
 * Capability names shown to the SPA for display only (api-spec `GET /me`).
 * The server enforces every check independently of these names.
 */
const CAPABILITIES_BY_ROLE: Record<Role, readonly string[]> = {
  ADMIN: [
    'user:manage',
    'role:manage',
    'agent:manage',
    'organization:manage',
    'report:view',
    'audit:view',
  ],
  AGENT: [
    'property:manage_assigned',
    'property:publish',
    'inspection:conduct',
    'application:review',
    'lease:generate',
  ],
  OWNER: [
    'property:create',
    'property:manage_own',
    'inspection:view_own',
    'lease:view_own',
    'application:decide',
  ],
  TENANT: [
    'listing:search',
    'listing:inquire',
    'viewing:request',
    'application:create',
    'lease:view_own',
  ],
  VENDOR: ['work_order:update'],
};

export function capabilitiesFor(roles: readonly Role[]): string[] {
  const set = new Set<string>();
  for (const role of roles) {
    for (const capability of CAPABILITIES_BY_ROLE[role]) set.add(capability);
  }
  return [...set].sort();
}
