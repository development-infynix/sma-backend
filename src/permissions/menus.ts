import type { Role } from '../auth/actor.js';

/** Every sidebar menu the admin can give a role (BR-42), in display order. Settings is not one: every admin, cluster and salon manager has it; nor is Dashboard, which every admin and cluster manager has. */
export const MENUS = [
  'sales',
  'clients',
  'calendar',
  'notices',
  'deepclean',
  'contests',
  'checklists',
  'reports',
  'leaves',
] as const;
export type Menu = (typeof MENUS)[number];

/** Sub-keys a menu can carry: a tab is on only with its menu (sales-module.md §2.4). */
export const SALES_TABS = ['sales:targets', 'sales:payments'] as const;
export type TabKey = (typeof SALES_TABS)[number];
export const TABS: Partial<Record<Menu, readonly TabKey[]>> = { sales: SALES_TABS };
export const TAB_PARENT: Record<TabKey, Menu> = { 'sales:targets': 'sales', 'sales:payments': 'sales' };

/** Everything a role can be granted: the menus, then their tabs. */
export type PermissionKey = Menu | TabKey;
export const PERMISSION_KEYS = [...MENUS, ...SALES_TABS] as const;

export function isTabKey(key: string): key is TabKey {
  return (SALES_TABS as readonly string[]).includes(key);
}

/** The roles whose menus can be changed. Admin always has everything. */
export const MENU_ROLES = ['cluster', 'manager', 'staff', 'hr'] as const satisfies readonly Role[];
export type MenuRole = (typeof MENU_ROLES)[number];

/**
 * Keys a role may never have: staff cannot fill in the checklist or see targets (S16). HR has only Leaves (leave-module.md L17): its scope is every salon, so any other
 * menu would show it every salon's data.
 */
export const LOCKED_MENUS: Record<MenuRole, readonly PermissionKey[]> = {
  cluster: [],
  manager: [],
  staff: ['checklists', 'sales:targets'],
  hr: PERMISSION_KEYS.filter((key) => key !== 'leaves'),
};

export function isMenuRole(value: string): value is MenuRole {
  return (MENU_ROLES as readonly string[]).includes(value);
}

/** Known keys only: the menus in display order, then the tabs. */
export function orderMenus(menus: readonly string[]): PermissionKey[] {
  return PERMISSION_KEYS.filter((key) => menus.includes(key));
}
