import { SetMetadata } from '@nestjs/common';
import type { Role } from '../auth/actor.js';

export const ALLOWED_ROLES = 'allowedRoles';
export const Roles = (...roles: Role[]) => SetMetadata(ALLOWED_ROLES, roles);
