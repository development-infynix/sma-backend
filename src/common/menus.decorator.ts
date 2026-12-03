import { SetMetadata } from '@nestjs/common';
import type { Menu } from '../permissions/menus.js';

export const REQUIRED_MENUS = 'requiredMenus';
/** Only for roles that have at least one of these menus (BR-42); admin always passes. */
export const Menus = (...menus: Menu[]) => SetMetadata(REQUIRED_MENUS, menus);
