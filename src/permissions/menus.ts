import type { Role } from '../auth/actor.js';

/** Every sidebar menu the admin can give a role (BR-42), in display order. Settings is admin only. */
export const MENUS = [
  'dashboard',
  'today',
  'sales',
  'notifications',
  'tasks',
  'deepclean',
  'contests',
  'history',
  'staff',
  'approvals',
  'notices',
  'records',
  'incentives',
  'salons',
  'checklists',
  'reports',
] as const;
export type Menu = (typeof MENUS)[number];

/** The roles whose menus can be changed. Admin always has everything. */
export const MENU_ROLES = ['cluster', 'manager', 'staff'] as const satisfies readonly Role[];
export type MenuRole = (typeof MENU_ROLES)[number];

/** Menus a role may never have: staff cannot manage accounts (BR-39) or fill in the salon checklist. */
export const LOCKED_MENUS: Record<MenuRole, readonly Menu[]> = {
  cluster: [],
  manager: [],
  staff: ['staff', 'salons', 'checklists'],
};

export function isMenuRole(value: string): value is MenuRole {
  return (MENU_ROLES as readonly string[]).includes(value);
}

/** Known menus only, in display order. */
export function orderMenus(menus: readonly string[]): Menu[] {
  return MENUS.filter((menu) => menus.includes(menu));
}
