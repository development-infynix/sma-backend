export type Role = 'admin' | 'cluster' | 'manager' | 'staff';

export type Actor = {
  id: string;
  name: string;
  role: Role;
  salonIds: string[];
  clusterSalonIds: string[];
};

export function isRole(value: string): value is Role {
  return value === 'admin' || value === 'cluster' || value === 'manager' || value === 'staff';
}
