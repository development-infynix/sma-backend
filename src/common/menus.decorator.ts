import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '../permissions/menus.js';

export const REQUIRED_MENUS = 'requiredMenus';
/** Only for roles that have at least one of these menus or tabs (BR-42); admin always passes. */
export const Menus = (...menus: PermissionKey[]) => SetMetadata(REQUIRED_MENUS, menus);
