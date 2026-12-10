import type { PermissionKey } from '../permissions/menus.js';

export type Role = 'admin' | 'cluster' | 'manager' | 'staff' | 'hr';

export type Actor = {
  id: string;
  name: string;
  role: Role;
  salonIds: string[];
  clusterSalonIds: string[];
  /** The menus and tabs their role has (BR-42); empty for admin, who has them all. */
  menus: PermissionKey[];
};

export function isRole(value: string): value is Role {
  return value === 'admin' || value === 'cluster' || value === 'manager' || value === 'staff' || value === 'hr';
}
