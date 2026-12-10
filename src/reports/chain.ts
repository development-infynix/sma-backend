import { HttpException, HttpStatus } from '@nestjs/common';
import type { Role } from '../auth/actor.js';
import { ErrorCodes } from '../common/codes.js';

export type ChainLevel = 'manager' | 'cluster' | 'admin';

const ABOVE: Record<Role, ChainLevel[]> = {
  admin: [],
  cluster: ['admin'],
  manager: ['cluster', 'admin'],
  staff: ['manager', 'cluster', 'admin'],
  // HR files no reports (leave-module.md L18); the controller refuses it before this is read.
  hr: [],
};

export function parseChain(role: Role, value: string): ChainLevel[] {
  const chain = value
    .split(',')
    .map((level) => level.trim())
    .filter(Boolean) as ChainLevel[];

  if (chain.length === 0) throw invalidChain(role);
  const allowed = ABOVE[role];
  if (chain.length > 3 || chain.some((level, index) => level !== allowed[index])) {
    throw invalidChain(role);
  }
  return chain;
}

export function chainSetting(role: Role): 'report_chain_staff' | 'report_chain_manager' | 'report_chain_cluster' | null {
  if (role === 'staff') return 'report_chain_staff';
  if (role === 'manager') return 'report_chain_manager';
  if (role === 'cluster') return 'report_chain_cluster';
  return null;
}

export function chainValue(chain: ChainLevel[]): string {
  return chain.join(',');
}

function invalidChain(role: Role): HttpException {
  return new HttpException(
    {
      code: ErrorCodes.VALIDATION,
      message: `Invalid approval chain for ${role}.`,
      details: { message: ['A chain must be a contiguous run of the roles above the filer.'] },
    },
    HttpStatus.BAD_REQUEST,
  );
}
