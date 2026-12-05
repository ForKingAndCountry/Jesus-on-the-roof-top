import { requireAdmin } from '@/lib/auth/guard';
import type { Actor } from './service';

/** Every /admin/users endpoint: super_admin only (permission users.manage). */
export async function requireUserManager(req: Request): Promise<Actor> {
  const admin = await requireAdmin(req, { permission: 'users.manage' });
  return { id: admin.id, name: admin.name, ip: admin.ip };
}
