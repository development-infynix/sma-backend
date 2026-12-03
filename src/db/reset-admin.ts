import bcrypt from 'bcryptjs';
import type { ClientBase } from 'pg';
import { passwordProblems } from '../auth/password-policy.js';

/**
 * Recovery for a lost admin password: the app has one admin and nobody else can reset it.
 * Sets the password, makes sure the account can sign in, and ends its sessions. Runs inside
 * the caller's transaction and returns the username. Only for someone with database access.
 */
export async function resetAdminPassword(client: ClientBase, password?: string): Promise<string> {
  if (!password) throw new Error('Set ADMIN_NEW_PASSWORD to the new password.');
  const problems = passwordProblems(password);
  if (problems.length > 0) throw new Error(`ADMIN_NEW_PASSWORD needs ${problems.join(', ')}.`);

  const admins = await client.query<{ id: string; name: string; username: string }>(
    "select id, name, username from users where role = 'admin' for update",
  );
  const admin = admins.rows[0];
  if (!admin || admins.rows.length > 1) {
    throw new Error(`Expected exactly one admin account, found ${admins.rows.length}. Nothing was changed.`);
  }

  await client.query('update users set password_hash = $2, active = true where id = $1', [
    admin.id,
    await bcrypt.hash(password, 10),
  ]);
  await client.query('delete from sessions where user_id = $1', [admin.id]);
  await client.query(
    `insert into settings_log
       (action, actor_id, actor_name, actor_role, subject_type, subject_id, subject_name, subject_role)
     values ('password_changed', 'server', 'Server command', 'admin', 'user', $1, $2, 'admin')`,
    [admin.id, admin.name],
  );
  return admin.username;
}
